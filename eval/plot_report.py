"""Rebuild report charts and overlays from saved evaluation records, without inference."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.font_manager import findfont
from PIL import Image, ImageDraw, ImageFont

from model.data import DEFAULT_DATA_ROOT, sha256_file

MODES = ("base", "qlora")
COLORS = ("#D9773F", "#147D9B")
GT_COLOR = "#16804C"
INK = "#142B3C"
MUTED = "#536878"
ABBREVIATIONS = {
    "text_clipping": "Clipping", "text_overlap": "Overlap", "low_contrast": "Contrast",
    "image_distortion": "Distortion", "element_misalignment": "Misalignment",
}


def read_jsonl(path: Path) -> dict:
    return {row["id"]: row for row in map(json.loads, path.read_text(encoding="utf-8").splitlines())}


def figure_style():
    plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 11, "axes.spines.top": False,
                         "axes.spines.right": False, "axes.labelcolor": INK, "text.color": INK,
                         "axes.titlecolor": INK, "xtick.color": MUTED, "ytick.color": MUTED,
                         "figure.facecolor": "white", "axes.edgecolor": "#CBD5DF",
                         "savefig.facecolor": "white", "axes.titleweight": "bold"})


def grouped_bars(ax, categories, series, labels, *, percentage=False):
    x = list(range(len(categories)))
    for offset, (values, label, color) in enumerate(zip(series, labels, COLORS)):
        heights = [0 if value is None else value for value in values]
        bars = ax.bar([value + (offset - .5) * .32 for value in x], heights, width=.30,
                      label=label, color=color, zorder=3)
        for bar, value in zip(bars, values):
            display = "N/A" if value is None else f"{value:.1%}" if percentage else f"{value:g}"
            ax.annotate(display, (bar.get_x() + bar.get_width() / 2, bar.get_height()),
                        xytext=(0, 4), textcoords="offset points", ha="center", fontsize=9)
    ax.set_xticks(x, categories)
    ax.set_axisbelow(True)
    ax.grid(axis="y", color="#E5EBF0")
    if percentage:
        ax.set_ylim(0, 1.15)
        ax.set_yticks([0, .25, .5, .75, 1], ["0%", "25%", "50%", "75%", "100%"])
    else:
        ax.set_ylim(0, max(1, *(value or 0 for values in series for value in values)) * 1.23)


def plot_metrics(metrics: dict, labels: tuple[str, str], output: Path, prefix: str):
    overall = [metrics[mode]["overall"] for mode in MODES]
    fig, axes = plt.subplots(1, 2, figsize=(11.8, 4.6), layout="constrained")
    grouped_bars(axes[0], ["Precision", "Recall", "F1"],
                 [[row["type_presence"][key] for key in ("precision", "recall", "f1")] for row in overall],
                 labels, percentage=True)
    axes[0].set_title("Image-level defect-type presence")
    grouped_bars(axes[1], ["Valid output", "Box precision", "Box recall", "Box F1"],
                 [[row[key] for key in ("valid_rate", "precision", "recall", "f1")] for row in overall],
                 labels, percentage=True)
    axes[1].set_title("Contract validity and IoU ≥ 0.50")
    axes[0].legend(frameon=False, loc="upper right")
    fig.suptitle(f"Paired visual inspection — {overall[0]['images']} images per model", size=17, weight="bold")
    fig.savefig(output / f"{prefix}-metrics.png", dpi=180)
    plt.close(fig)

    fig, axes = plt.subplots(1, 3, figsize=(13.2, 4.6), layout="constrained")
    grouped_bars(axes[0], ["FP boxes", "FN boxes"], [[row["fp"], row["fn"]] for row in overall], labels)
    axes[0].set_title("Localization errors")
    kinds = ("invalid_bbox", "invalid_structure")
    status_colors = ("#2D8D76", "#D99A45", "#B65F55", "#8A83A8")
    bottom = [0, 0]
    series = [
        ("Valid", [row["valid"] for row in overall]),
        ("Bad coordinates", [row["failures"].get(kinds[0], 0) for row in overall]),
        ("Other invalid output", [row["failures"].get(kinds[1], 0) for row in overall]),
        ("Other failures", [row["images"] - row["valid"] - sum(row["failures"].get(kind, 0) for kind in kinds)
                            for row in overall]),
    ]
    for (legend, values), color in zip(series, status_colors):
        bars = axes[1].bar(labels, values, bottom=bottom, color=color, width=.58, label=legend)
        for index, (bar, value) in enumerate(zip(bars, values)):
            if value:
                axes[1].text(bar.get_x() + bar.get_width() / 2, bottom[index] + value / 2,
                             str(value), color="white", ha="center", va="center", weight="bold")
            bottom[index] += value
    axes[1].set_title("First-attempt outcomes")
    axes[1].set_ylim(0, max(bottom) + 1)
    axes[1].legend(frameon=False, fontsize=8, loc="upper center", bbox_to_anchor=(.5, -.10))
    grouped_bars(axes[2], ["P50", "P95"],
                 [[round(row["latency_ms"][key] / 1000, 2) if row["latency_ms"][key] is not None else None
                   for key in ("p50", "p95")] for row in overall], labels)
    axes[2].set_title("First-attempt latency (s)")
    axes[0].legend(frameon=False, loc="upper right")
    fig.suptitle("Error and service reliability breakdown", size=17, weight="bold")
    fig.savefig(output / f"{prefix}-errors-latency.png", dpi=180)
    plt.close(fig)


FONT_PATH = findfont("DejaVu Sans")
BOLD_PATH = findfont("DejaVu Sans:weight=bold")


def _font(size: int, bold=False):
    return ImageFont.truetype(BOLD_PATH if bold else FONT_PATH, size)


def render_panels(panels: list[tuple], output: Path, *, columns: int, panel_width: int, title: str):
    """Draw actual source pixels and scaled half-open boxes with per-panel captions."""
    gap, margin, header, footer = 18, 22, 74, 130
    max_aspect = max(source.height / source.width for _, _, source, _, _ in panels)
    image_height = min(660, round((panel_width - 24) * max_aspect))
    panel_height = header + image_height + footer
    rows = (len(panels) + columns - 1) // columns
    width = 2 * margin + columns * panel_width + (columns - 1) * gap
    height = 72 + rows * panel_height + (rows - 1) * gap + margin
    canvas = Image.new("RGB", (width, height), "#F1F5F8")
    draw = ImageDraw.Draw(canvas)
    draw.text((margin, 20), title, fill=INK, font=_font(26, True))
    for index, (name, status, source, defects, color) in enumerate(panels):
        x = margin + (index % columns) * (panel_width + gap)
        y = 62 + (index // columns) * (panel_height + gap)
        draw.rounded_rectangle((x, y, x + panel_width, y + panel_height), radius=12, fill="white", outline="#CFD9E2")
        draw.text((x + 12, y + 12), name, fill=INK, font=_font(19, True))
        draw.text((x + 12, y + 38), status, fill=color or MUTED, font=_font(13, True))
        ratio = min((panel_width - 24) / source.width, image_height / source.height)
        render_size = (round(source.width * ratio), round(source.height * ratio))
        display = source.convert("RGB").resize(render_size, Image.Resampling.BICUBIC)
        px, py = x + (panel_width - display.width) // 2, y + header + (image_height - display.height) // 2
        canvas.paste(display, (px, py))
        draw.rectangle((px - 1, py - 1, px + display.width, py + display.height), outline="#CBD5DF")
        grouped = {}
        for number, defect in enumerate(defects, 1):
            grouped.setdefault(tuple(defect["bbox"]), []).append(str(number))
        for box, numbers in grouped.items():
            sx, sy = display.width / source.width, display.height / source.height
            x1, y1, x2, y2 = px + round(box[0] * sx), py + round(box[1] * sy), +                px + round(box[2] * sx) - 1, py + round(box[3] * sy) - 1
            draw.rectangle((x1, y1, max(x1, x2), max(y1, y2)), outline=color, width=3)
            label = "/".join(numbers)
            label_width = round(draw.textlength(label, font=_font(12, True))) + 8
            badge_y = max(py, y1 - 18)
            badge_x = min(x1, px + display.width - label_width)
            draw.rounded_rectangle((badge_x, badge_y, badge_x + label_width, badge_y + 17), radius=3, fill=color)
            draw.text((badge_x + 4, badge_y + 1), label, fill="white", font=_font(12, True))
        text_y = y + header + image_height + 8
        for number, defect in enumerate(defects, 1):
            box = ",".join(map(str, defect["bbox"]))
            draw.text((x + 12, text_y + (number - 1) * 19),
                      f"{number}. {ABBREVIATIONS[defect['type']]} [{box}]",
                      font=_font(13), fill=INK)
    canvas.save(output)


def load_image(row: dict, root: Path):
    path = root / row["image"]
    if row.get("image_sha256") and sha256_file(path) != row["image_sha256"]:
        raise ValueError(f"image content changed: {row['id']}")
    with Image.open(path) as image:
        return image.convert("RGB")


def plot_case(root: Path, row: dict, labels: tuple[str, str], predictions: dict, output: Path):
    source = load_image(row, root)
    truth = row["target"]["defects"]
    panels = [("Input", f"{source.width} × {source.height} pixels", source, [], None),
              ("Ground truth", f"{len(truth)} annotated defect(s)", source, truth, GT_COLOR)]
    for mode, label, color in zip(MODES, labels, COLORS):
        record = predictions[mode].get(row["id"], {})
        defects = record["result"]["defects"] if record.get("status") == "valid" else []
        status = f"VALID · {len(defects)} box(es)" if record.get("status") == "valid" else (
            f"NO RESULT · {record.get('failure_reason') or 'missing'}"
        )
        panels.append((label, status, source, defects, color))
    portrait = source.height > source.width
    render_panels(panels, output / f"case-{row['id']}.png", columns=4 if portrait else 2,
                  panel_width=345 if portrait else 680, title=f"{row['id']} — pixel-level comparison")


def plot_preprocessing(audit: Path, root: Path, truth: dict, output: Path):
    data = json.loads(audit.read_text(encoding="utf-8"))
    examples = {example["id"]: example for example in data["processor_examples"]}
    chosen = [examples[key] for key in ("p0011", "p0007", "p0012")]
    names = ["p0011 Normal", "p0007 Single", "p0012 Dual"]
    fig, ax = plt.subplots(figsize=(11, 4.3), layout="constrained")
    left = [0] * len(chosen)
    components = [
        ("Visual tokens · masked", [row["image_tokens"] for row in chosen], "#8FAABC"),
        ("Other prompt tokens · masked", [row["prompt_tokens"] - row["image_tokens"] for row in chosen], "#DAE2E9"),
        ("Assistant + EOS · supervised", [row["supervised_tokens"] for row in chosen], "#167D9A"),
        ("Trailing template · masked", [row["sequence_tokens"] - row["prompt_tokens"] - row["supervised_tokens"]
                                        for row in chosen], "#243F53"),
    ]
    for label, values, color in components:
        bars = ax.barh(names, values, left=left, color=color, height=.53, label=label)
        for index, (bar, value) in enumerate(zip(bars, values)):
            if value >= 60:
                ax.text(left[index] + value / 2, bar.get_y() + bar.get_height() / 2, str(value),
                        ha="center", va="center", color="white" if color == "#167D9A" else INK)
            left[index] += value
    ax.set_xlim(0, max(left) * 1.17)
    for index, row in enumerate(chosen):
        ax.text(left[index] + 12, index, f"{row['supervised_tokens']} supervised", va="center", fontsize=9)
    ax.set_xlabel("Token count (categories grouped)")
    ax.invert_yaxis()
    ax.set_title("Actual Qwen processor — assistant-only supervision", loc="left", size=16)
    ax.legend(frameon=False, ncol=2, loc="upper center", bbox_to_anchor=(.5, -.16), fontsize=9)
    fig.savefig(output / "preprocessing-token-mask.png", dpi=180)
    plt.close(fig)
    row, example = truth["p0007"], examples["p0007"]
    source = load_image(row, root)
    resized = source.resize(tuple(example["processed_size"]), Image.Resampling.BICUBIC)
    processed = json.loads(example["target_text"])["defects"]
    panels = [
        ("Original annotation", f"{source.width} × {source.height} original", source, row["target"]["defects"], GT_COLOR),
        ("Resized training target", f"{resized.width} × {resized.height} processed", resized, processed, COLORS[1]),
    ]
    render_panels(panels, output / "preprocessing-coordinate.png", columns=2, panel_width=355,
                  title="p0007 — verified coordinate conversion")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, required=True)
    parser.add_argument("--data-root", type=Path, default=DEFAULT_DATA_ROOT)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--labels", nargs=2, default=["Base", "QLoRA"])
    parser.add_argument("--cases", nargs="+", default=[])
    parser.add_argument("--processor-audit", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    figure_style()
    metrics = json.loads((args.run / "metrics.json").read_text(encoding="utf-8"))
    run_metadata = json.loads((args.run / "run.json").read_text(encoding="utf-8"))
    truth = read_jsonl(args.run / "truth.jsonl")
    predictions = {mode: read_jsonl(args.run / mode / "predictions.jsonl") for mode in MODES}
    prefix = "api" if run_metadata["backend"] == "openrouter" else "local"
    plot_metrics(metrics, tuple(args.labels), args.output, prefix)
    for identifier in args.cases:
        plot_case(args.data_root, truth[identifier], tuple(args.labels), predictions, args.output)
    if args.processor_audit:
        plot_preprocessing(args.processor_audit, args.data_root, truth, args.output)


if __name__ == "__main__":
    main()
