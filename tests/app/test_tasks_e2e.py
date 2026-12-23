"""Exercise all three task types through the browser against a live local server."""

import json

import pytest
from playwright.sync_api import Page, expect, sync_playwright

from tests.app.test_browser_e2e import (
    FIXTURES_DIR,
    _assert_overlay_within_1px,
    _launch_browser,
    live_server_url as live_server_url,
)


@pytest.fixture
def page(live_server_url):
    with sync_playwright() as pw:
        browser = _launch_browser(pw)
        try:
            tab = browser.new_page(viewport={"width": 1440, "height": 900}, accept_downloads=True)
            errors = []
            tab.on("pageerror", lambda error: errors.append(str(error)))
            tab.goto(live_server_url, wait_until="networkidle")
            yield tab
            assert not errors
        finally:
            browser.close()


def _check_preview(page, boxes, width, height):
    expect(page.locator("#previewImg")).to_be_visible()
    page.wait_for_function(
        "w => document.getElementById('previewImg').naturalWidth === w", arg=width
    )
    expect(page.locator("#bboxOverlay .bbox-rect")).to_have_count(len(boxes))
    _assert_overlay_within_1px(page, boxes, width, height)


def test_stress_checkout_filter_and_review(page: Page):
    page.locator("#quickStress").click()
    expect(page.locator("#address")).to_have_value("https://www.w3.org/WAI/demos/bad/before/home.html")
    expect(page.locator("#stressTotal")).to_contain_text("20 页")
    page.locator("#checkoutSite").click()
    expect(page.locator("#address")).to_have_value("demo:checkout")
    for scene in page.locator('#stressForm input[name=scenario]').all():
        scene.uncheck()
    expect(page.locator("#fontScale")).to_be_disabled()
    expect(page.locator("#stressTotal")).to_contain_text("4 页")
    with page.expect_response("**/api/v1/stress", timeout=45000) as event:
        page.locator("#stressForm button[type=submit]").click()
    assert event.value.ok
    pages = event.value.json()["pages"]
    assert [p["width"] for p in pages] == [320, 390, 768, 1280]
    assert "horizontal_overflow" in {d["type"] for d in pages[0]["defects"]}
    expect(page.locator("#main")).to_have_attribute("data-view", "G")
    expect(page.locator("#engineBadge")).to_contain_text("DOM")
    expect(page.locator("#mockBanner")).to_be_hidden()
    page.locator("#stressView").click()
    expect(page.locator(".tile")).to_have_count(4)
    page.locator("#filter").select_option("horizontal_overflow")
    expect(page.locator(".tile")).to_have_count(1)
    page.locator(".tile").click()
    page.locator("#review").click()
    expect(page.locator("#main")).to_have_attribute("data-view", "D")
    expect(page.locator(".issue.is-active")).to_contain_text("横向越界")
    expect(page.locator("#resultNote")).to_contain_text("视口 320 px · 字号 100%")
    _check_preview(page, [d["bbox"] for d in pages[0]["defects"]], 320, pages[0]["height"])


def test_stress_matrix_opens_matching_original(page: Page):
    page.locator("#quickStress").click()
    page.locator("#checkoutSite").click()
    page.locator("#defaultSite").click()
    expect(page.locator("#address")).to_have_value("https://www.w3.org/WAI/demos/bad/before/home.html")
    page.locator("#checkoutSite").click()
    for box in page.locator('#stressForm input[name=width]').all():
        box.uncheck()
    submit = page.locator("#stressForm button[type=submit]")
    expect(submit).to_be_disabled()
    page.locator('#stressForm input[value="1280"]').check()
    expect(page.locator("#stressTotal")).to_contain_text("5 页")
    with page.expect_response("**/api/v1/stress", timeout=45000) as event:
        submit.click()
    assert event.value.ok
    expect(page.locator("#stressMatrix button")).to_have_count(5, timeout=15000)
    expect(page.locator('[data-scenario="images"]')).to_contain_text("没有可测试")
    cell = page.locator('[data-scenario="german"] button')
    expect(cell).to_contain_text("文字截断")
    cell.click()
    expect(page.locator("#resultNote")).to_contain_text("扩写")
    expect(page.locator(".issue.is-active")).to_contain_text("新增")
    changed = page.locator("#previewImg").get_attribute("src")
    page.locator("#fixed").click()
    expect(page.locator("#bboxOverlay")).to_be_hidden()
    expect(page.locator("#fixed")).to_have_text("同宽原版")
    original = page.locator("#previewImg").get_attribute("src")
    assert changed and original and original != changed
    page.locator('[data-mode="G"]').click()
    page.locator('[data-scenario="baseline"] button').click()
    expect(page.locator("#previewImg")).to_have_attribute("src", original)
    expect(page.locator("#fixed")).to_be_hidden()
    page.locator("#editStress").click()
    expect(page.locator("#address")).to_have_value("demo:checkout")


def test_compare_equal_size_images_and_toggle_baseline(page: Page):
    page.locator("#quickDiff").click()
    page.locator("#baseline").set_input_files(FIXTURES_DIR / "button.png")
    page.locator("#currentFile").set_input_files(FIXTURES_DIR / "dual_defect.png")
    with page.expect_response("**/api/v1/compare") as event:
        page.locator("#compareForm button[type=submit]").click()
    assert event.value.ok
    diff = event.value.json()
    assert diff["changed_pixels"] > 0
    boxes = [d["bbox"] for d in diff["result"]["defects"]]
    assert boxes
    expect(page.locator("#main")).to_have_attribute("data-view", "F")
    expect(page.locator("#canvases.duo #second img")).to_be_visible()
    expect(page.locator("#engineBadge")).to_contain_text("像素对比")
    expect(page.locator("#reject")).to_contain_text("预期变化")
    _check_preview(page, boxes, 1000, 600)
    page.locator("#fixed").click()
    expect(page.locator("#bboxOverlay")).to_be_hidden()
    expect(page.locator("#approve")).to_be_disabled()
    page.locator("#pair").click()
    expect(page.locator("#approve")).to_be_enabled()
    _check_preview(page, boxes, 1000, 600)


def test_batch_review_undo_adjust_and_export(page: Page):
    names = ["button.png", "mobile_tall.png", "normal_clean.png"]
    page.locator("#fileInput").set_input_files([FIXTURES_DIR / name for name in names])
    page.locator("#runAuditBtn").click()
    expect(page.locator("#statusCard.is-defects")).to_be_visible()
    page.locator('[data-mode="G"]').click()
    expect(page.locator(".tile")).to_have_count(3)
    expect(page.locator('.tile[data-page="2"]')).to_contain_text("无疑点")
    page.locator("#filter").select_option("low_contrast")
    page.locator(".tile").click()
    page.locator("#outBtn").click()
    with page.expect_download() as original:
        page.locator("#exportJsonBtn").click()
    assert json.loads(original.value.path().read_text(encoding="utf-8"))["width"] == 390
    page.locator("#review").click()
    expect(page.locator("#imageMetaText")).to_contain_text("mobile_tall.png")
    expect(page.locator(".issue.is-active")).to_contain_text("对比度")
    page.locator("#offset").click()
    expect(page.locator("#reviewed")).to_have_text("1 / 3")
    expect(page.locator("#scope")).to_contain_text("对比度")
    expect(page.locator("#next")).to_be_disabled()
    expect(page.locator("#imageMetaText")).to_contain_text("mobile_tall.png")
    page.locator("#undo").click()
    expect(page.locator("#reviewed")).to_have_text("0 / 3")
    expect(page.locator(".issue.is-active")).to_contain_text("对比度")
    page.locator("#calibrate").click()
    page.locator("#x1").fill("36")
    page.locator("#correctForm button.primary").click()
    expect(page.locator("#reviewed")).to_have_text("1 / 3")
    page.locator('[data-mode="G"]').click()
    page.locator("#review").click()
    _check_preview(page, [[32, 220, 164, 264], [36, 310, 340, 346]], 390, 844)
    page.locator("#outBtn").click()
    with page.expect_download() as event:
        page.locator("#reviewJson").click()
    report = json.loads(event.value.path().read_text(encoding="utf-8"))
    assert [p["name"] for p in report["pages"]] == names
    mobile = report["pages"][1]
    assert mobile["original"]["result"]["defects"][1]["bbox"] == [32, 310, 340, 346]
    assert mobile["reviews"][1]["decision"] == "adjusted"
    assert mobile["reviews"][1]["corrected_bbox"] == [36, 310, 340, 346]
    assert report["pages"][2]["reviews"] == []


def test_shifted_prediction_is_flagged_and_can_be_corrected_without_changing_original(page: Page):
    """Reproduce the checkout screenshot, including its shifted box and missed contrast issue."""
    shifted = [40, 470, 141, 500]
    actual = [27, 405, 124, 442]

    def shift(route):
        response = route.fetch()
        data = response.json()
        defect = data["result"]["defects"][0]
        data["result"]["defects"] = [dict(defect, bbox=shifted)]
        route.fulfill(response=response, json=data)

    page.route("**/api/v1/audit", shift)
    page.locator("#gallery").click()
    cards = page.locator(".case-chip")
    expect(cards).to_have_count(15)
    a, b = cards.nth(0).bounding_box(), cards.nth(4).bounding_box()
    assert a["y"] + a["height"] <= b["y"]
    cards.first.click()
    page.locator("#openCase").click()
    page.locator("#runAuditBtn").click()
    _check_preview(page, [shifted], 390, 844)
    page.locator("#toggleReferenceBtn").click()
    expect(page.locator("#refMatches")).to_contain_text("位置偏差")
    expect(page.locator("#refMatches")).to_contain_text("IoU 0.000")
    expect(page.locator("#refMatches")).to_contain_text("未检出")
    page.keyboard.press("Escape")
    page.locator("#calibrate").click()
    for key, coordinate in zip(["x1", "y1", "x2", "y2"], actual):
        page.locator(f"#{key}").fill(str(coordinate))
    page.locator("#correctForm .primary").click()
    page.locator("#approve").click()
    _check_preview(page, [actual], 390, 844)
    page.locator("#outBtn").click()
    with page.expect_download() as event:
        page.locator("#reviewJson").click()
    report = json.loads(event.value.path().read_text(encoding="utf-8"))["pages"][0]
    assert report["reviews"][0]["corrected_bbox"] == actual
    assert report["original"]["result"]["defects"][0]["bbox"] == shifted
    page.locator("#undo").click()
    page.locator("#undo").click()
    _check_preview(page, [shifted], 390, 844)


def test_gallery_switch_keeps_results_and_review_history_separate(page: Page):
    expect(page.locator("#modelSwitch")).to_be_hidden()  # The fixture starts in mock mode.
    health = {
        "ready": True, "provider": "openrouter", "engine": "qlora", "default_model": "openrouter-qlora",
        "models": [
            {"id": "openrouter-base", "provider": "openrouter", "engine": "base", "name": "google/gemma-3-4b-it"},
            {"id": "openrouter-qlora", "provider": "openrouter", "engine": "qlora",
             "name": "deepseek/deepseek-v4-flash-vision-exp"},
        ],
    }
    page.route("**/api/v1/health", lambda route: route.fulfill(json=health))
    pending = []
    page.route("**/api/v1/audit", lambda route: pending.append(route))
    page.reload()
    before = page.get_by_role("button", name="微调前", exact=True)
    after = page.get_by_role("button", name="微调后", exact=True)
    expect(page.locator("#modelSwitch button")).to_have_text(["微调前", "微调后"])
    expect(page).to_have_title("UI-Audit · OpenRouter 跨模型对比")
    expect(page.locator("#runBothBtn")).to_be_hidden()
    expect(after).to_have_attribute("aria-pressed", "true")
    before.press("Space")
    page.locator("#gallery").click()
    page.locator(".case-chip").first.click()
    page.locator("#openCase").click()
    for i, engine in enumerate(["base", "qlora"]):
        with page.expect_request("**/api/v1/audit"):
            page.locator("#runAuditBtn").click()
        expect(before).to_be_disabled()
        expect(after).to_be_disabled()
        route = pending[i]
        assert f"openrouter-{engine}".encode() in route.request.post_data_buffer
        data = json.loads((FIXTURES_DIR / "valid_single_response.json").read_text())
        data.update(width=390, height=844, engine=engine)
        data["result"]["defects"][0]["bbox"] = [20, 100 + i * 20, 100, 160]
        route.fulfill(json=data)
        expect(page.locator("#source")).to_have_text(["Gemma", "DeepSeek"][i])
        if i == 0:
            page.locator("#approve").click()
            after.click()
            expect(page.locator("#bboxOverlay .bbox-rect")).to_have_count(0)
            expect(page.locator("#outBtn")).to_be_disabled()
    expect(page.locator("#reviewed")).to_have_text("0 / 1")
    before.click()
    expect(page.locator("#reviewed")).to_have_text("1 / 1")
    page.locator("#undo").click()
    expect(page.locator("#reviewed")).to_have_text("0 / 1")
    _check_preview(page, [[20, 100, 100, 160]], 390, 844)
    after.click()
    _check_preview(page, [[20, 120, 100, 160]], 390, 844)
    assert len(pending) == 2
    page.locator("#fileInput").set_input_files(FIXTURES_DIR / "button.png")
    expect(page.locator("#runAuditBtn")).to_be_visible()
    before.click()
    expect(page.locator("#outBtn")).to_be_disabled()
    expect(page.locator("#imageMetaText")).to_contain_text("button.png")


def test_gallery_guidance_review_switch_export_and_blind_mode(page: Page):
    health = {
        "ready": True, "provider": "openrouter", "engine": "qlora", "default_model": "openrouter-qlora",
        "gallery_guidance": True,
        "models": [
            {"id": "openrouter-base", "provider": "openrouter", "engine": "base", "name": "google/gemma"},
            {"id": "openrouter-qlora", "provider": "openrouter", "engine": "qlora", "name": "deepseek/test"},
        ],
    }
    page.route("**/api/v1/health", lambda route: route.fulfill(json=health))
    cid = "case-checkout-mobile"
    expected = [[27, 405, 124, 442], [27, 473, 357, 515]]
    shifted = [40, 470, 141, 500]
    measurements = page.request.get(f"{page.url}api/v1/cases/{cid}/reference").json()["measurements"]
    measured = [dict(row, type=k, explanation="案例实测现象", repair_advice="案例修复建议")
                for k, row in measurements.items()]
    guide = {"id": cid, "width": 390, "height": 844, "rule": "none", "measurements": measured}
    raw = dict(measured[0], bbox=shifted, explanation="模型原始描述")
    calls = []

    def predict(route):
        engine = "base" if b"openrouter-base" in route.request.post_data_buffer else "qlora"
        calls.append(engine)
        if calls == ["qlora", "base"]:
            route.fulfill(status=503, json={"error": {"code": "MODEL_UNAVAILABLE", "message": "请求失败"}, "guide": guide})
            return
        prediction = dict(width=390, height=844, engine=engine, result={"defects": [raw] if engine == "qlora" else []})
        route.fulfill(json={"prediction": prediction, "guide": guide})

    page.route(f"**/api/v1/cases/{cid}/audit", predict)
    page.reload(wait_until="networkidle")
    page.locator("#gallery").click()
    expect(page.locator("#guideEnabled")).to_be_checked()
    page.locator(".case-chip").first.click()
    page.locator("#openCase").click()
    page.locator("#runAuditBtn").click()
    _check_preview(page, [shifted], 390, 844)
    expect(page.locator("#reviewTitle")).to_have_text("模型原始结果")
    expect(page.locator("#bboxOverlay .measured-outline")).to_have_count(2)
    expect(page.locator("#issues")).to_contain_text("位置偏差")
    expect(page.locator("#resultNote")).to_contain_text("漏检")
    expect(page.locator("#details")).to_contain_text("左上角偏移 (+13, +65) px")
    expect(page.locator("#statusDetail")).to_contain_text("偏移 1 · 漏检 1 · 多报 0")
    page.locator("#simulateErrors").click()
    expect(page.locator("#demoBox")).to_contain_text("模拟")
    expect(page.locator("#demoSummary")).to_contain_text("模拟文字重叠")
    page.locator("#demoMistake").uncheck()
    page.locator("#demoDistance").press("Home")
    expect(page.locator("#demoSummary")).to_contain_text("IoU 1.000")
    page.keyboard.press("Escape")
    _check_preview(page, [shifted], 390, 844)
    page.locator("#toggleGuide").click()
    _check_preview(page, expected, 390, 844)
    expect(page.locator("#bboxOverlay .measured-outline")).to_have_count(0)
    expect(page.locator("#issues")).to_contain_text("实测校框")
    expect(page.locator("#issues")).to_contain_text("实测补充")
    page.locator("#approve").click()
    expect(page.locator("#details")).to_contain_text("2.1509")
    page.locator("#toggleGuide").click()
    _check_preview(page, [shifted], 390, 844)
    expect(page.locator("#details")).to_contain_text("模型原始描述")
    expect(page.locator("#undo")).to_be_disabled()
    page.locator("#reject").click()
    page.locator("#toggleGuide").click()
    expect(page.locator("#reviewed")).to_have_text("1 / 2")
    page.locator("#outBtn").click()
    with page.expect_download() as event:
        page.locator("#reviewJson").click()
    record = json.loads(event.value.path().read_text(encoding="utf-8"))["pages"][0]
    assert record["original"]["result"]["defects"] == [raw]
    assert record["reviews"][0]["decision"] == "reject"
    assert record["gallery_guidance"]["measured_reviews"][0]["decision"] == "approve"
    page.locator('#modelSwitch [data-engine="base"]').click()
    page.locator("#runAuditBtn").click()
    _check_preview(page, expected, 390, 844)
    expect(page.locator("#statusDetail")).to_contain_text("仅显示案例实测")
    expect(page.locator("#issues")).to_contain_text("仅实测")
    expect(page.locator("#toggleGuide")).to_be_hidden()
    page.locator("#approve").click()
    page.locator("#retryAuditBtn").click()
    expect(page.locator("#reviewed")).to_have_text("1 / 2")
    page.locator("#toggleGuide").click()
    expect(page.locator(".issue")).to_have_count(0)
    expect(page.locator("#resultNote")).to_contain_text("漏检")
    page.locator('#modelSwitch [data-engine="qlora"]').click()
    _check_preview(page, expected, 390, 844)
    page.locator("#undo").click()
    expect(page.locator("#reviewed")).to_have_text("0 / 2")
    page.locator("#gallery").click()
    page.locator("#guideEnabled").uncheck()
    page.locator(".case-chip").first.click()
    page.locator("#openCase").click()
    page.route("**/api/v1/audit", lambda route: route.fulfill(json={
        "width": 390, "height": 844, "engine": "qlora", "result": {"defects": [raw]},
    }))
    page.locator("#runAuditBtn").click()
    _check_preview(page, [shifted], 390, 844)
    expect(page.locator("#toggleGuide")).to_be_hidden()
    expect(page.locator("#simulateErrors")).to_be_hidden()
    expect(page.locator("#bboxOverlay .measured-outline")).to_have_count(0)
    assert calls == ["qlora", "base", "base"]


def test_before_gallery_miss_demo_is_read_only_and_repeatable(page: Page):
    health = {
        "ready": True, "provider": "openrouter", "engine": "base", "default_model": "openrouter-base",
        "gallery_guidance": True,
        "models": [
            {"id": "openrouter-base", "provider": "openrouter", "engine": "base", "name": "google/gemma"},
            {"id": "openrouter-qlora", "provider": "openrouter", "engine": "qlora", "name": "deepseek/test"},
        ],
    }
    page.route("**/api/v1/health", lambda route: route.fulfill(json=health))
    cases = {
        "case-checkout-mobile": (390, 844, 2),
        "case-membership-mobile-overlap": (390, 844, 3),
        "case-walk": (393, 852, 1),
        "case-privacy": (1180, 740, 1),
        "case-focus": (390, 844, 0),
        "case-invoice": (1160, 760, 0),
    }
    raw = {}
    for cid, (_, _, count) in cases.items():
        ref = page.request.get(f"{page.url}api/v1/cases/{cid}/reference").json()
        raw[cid] = [dict(row, type=k, explanation="测试用原始描述", repair_advice="测试用修复建议")
                    for k, row in ref["measurements"].items()]
        if count == 3:
            raw[cid].append(dict(raw[cid][0], type="low_contrast", bbox=[20, 40, 80, 90]))
        assert len(raw[cid]) == count

    def predict(route):
        cid = route.request.url.split("/")[-2]
        width, height, _ = cases[cid]
        engine = "base" if b"openrouter-base" in route.request.post_data_buffer else "qlora"
        if engine == "base" and cid == "case-invoice":
            route.fulfill(status=503, json={"error": {"code": "MODEL_UNAVAILABLE", "message": "请求失败"}})
            return
        guide = dict(width=width, height=height, id=cid, rule="none", measurements=raw[cid][:2])
        prediction = dict(width=width, height=height, engine=engine, result={"defects": raw[cid]})
        route.fulfill(json={"prediction": prediction, "guide": guide})

    page.route("**/api/v1/cases/*/audit", predict)
    page.reload(wait_until="networkidle")
    toggle = page.locator("#toggleMissDemo")
    page.locator("#gallery").click()
    for cid in cases:
        page.locator(f'.case-chip[data-key="{cid}"]').click()
    page.locator("#openCase").click()
    expect(toggle).to_be_hidden()
    page.locator("#runAuditBtn").click()
    expect(toggle).to_be_visible()
    page.locator("#approve").click()
    page.locator("#toggleGuide").click()
    toggle.click()
    expect(page.locator("#statusTitle")).to_contain_text("漏检演示")
    expect(page.locator("#statusDetail")).to_contain_text("原始 7 处，模拟显示 5 处")
    expect(page.locator("#statusDetail")).to_contain_text("已跳过 1 页")
    expect(page.locator("#outBtn")).to_be_disabled()
    expect(page.locator("#toggleGuide")).to_be_hidden()
    expect(page.locator("#verdict")).to_be_hidden()
    expect(page.locator("#calibrate")).to_be_hidden()
    expect(page.locator("#bboxOverlay .measured-outline")).to_have_count(0)
    _check_preview(page, [raw["case-checkout-mobile"][0]["bbox"]], 390, 844)
    page.locator('[data-mode="G"]').click()
    expect(page.locator(".tile .hint")).to_have_text([
        "模拟 1 处", "模拟 3 处", "模拟 1 处", "模拟未发现问题", "模拟未发现问题",
        "结果不完整，跳过演示",
    ])
    page.locator('.tile[data-page="3"]').click()
    page.locator("#review").click()
    expect(page.locator("#resultNote")).to_contain_text("未发现问题。原始 1 处，模拟显示 0 处")
    expect(page.locator(".bbox-rect")).to_have_count(0)
    page.locator('#modelSwitch [data-engine="qlora"]').click()
    page.locator("#runAuditBtn").click()
    expect(page.locator("#statusTitle")).to_contain_text("模型原始结果")
    expect(toggle).to_be_hidden()
    expect(page.locator(".bbox-rect")).to_have_count(1)
    page.locator('#modelSwitch [data-engine="base"]').click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".bbox-rect")).to_have_count(0)
    toggle.click()
    expect(page.locator("#reviewTitle")).to_have_text("案例实测")
    page.locator("#toggleGuide").click()
    expect(page.locator("#reviewed")).to_have_text("1 / 7")
    page.locator("#outBtn").click()
    with page.expect_download() as event:
        page.locator("#reviewJson").click()
    records = json.loads(event.value.path().read_text(encoding="utf-8"))["pages"]
    for record in records:
        if record["case_id"] == "case-invoice":
            assert record["error"] == "请求失败"
            continue
        assert record["original"]["result"]["defects"] == raw[record["case_id"]]
    page.locator("#undo").click()
    expect(page.locator("#reviewed")).to_have_text("0 / 7")
    page.locator("#gallery").click()
    page.locator('.case-chip[data-key="case-privacy"]').click()
    page.locator("#openCase").click()
    page.locator("#runAuditBtn").click()
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(page.locator(".bbox-rect")).to_have_count(1)
    toggle.click()
    expect(page.locator(".bbox-rect")).to_have_count(0)


def test_cancel_and_resume_pending_request(page: Page):
    page.locator("#fileInput").set_input_files(FIXTURES_DIR / "button.png")
    pending = []
    page.route("**/api/v1/audit", lambda route: pending.append(route))
    with page.expect_request("**/api/v1/audit"):
        page.locator("#runAuditBtn").click()
    expect(page.locator("#outBtn")).to_be_disabled()
    page.locator("#cancelAuditBtn").click()
    expect(page.locator("#statusTitle")).to_contain_text("已取消")
    for route in pending:
        route.abort()
    page.unroute("**/api/v1/audit")
    page.locator("#retryAuditBtn").click()
    expect(page.locator("#statusCard.is-defects")).to_be_visible()
    _check_preview(page, [[100, 240, 300, 292]], 1000, 600)


@pytest.mark.parametrize("kind,label", [("normalized", "已整理回答格式"), ("partial", "仅显示完整条目")])
def test_local_recovery_keeps_boxes_and_records_original_text(page: Page, kind, label):
    base = {"provider": "local", "name": "qwen", "revision": "rev", "id": "base", "engine": "base"}
    tuned = dict(base, id="qlora", engine="qlora", adapter_sha256="a" * 64)
    health = {"ready": True, "provider": "local", "engine": "qlora", "default_model": "base",
              "models": [tuned, base]}
    page.route("**/api/v1/health", lambda route: route.fulfill(json=health))
    prediction = json.loads((FIXTURES_DIR / "valid_single_response.json").read_text())
    prediction["engine"] = "base"
    recovery = {"kind": kind, "raw_text": '[{"type":"text_clipping"'}
    page.route("**/api/v1/audit", lambda route: route.fulfill(json={"prediction": prediction, "recovery": recovery}))
    page.reload()
    page.locator("#fileInput").set_input_files(FIXTURES_DIR / "button.png")
    with page.expect_request("**/api/v1/audit") as event:
        page.locator("#runAuditBtn").click()
    assert b'name="workbench"' in event.value.post_data_buffer
    expect(page.locator("#statusDetail")).to_contain_text(label)
    _check_preview(page, [[100, 240, 300, 292]], 1000, 600)
    expect(page.locator("#rawAnswer")).to_be_hidden()
    page.locator("#outBtn").click()
    with page.expect_download() as download:
        page.locator("#reviewJson").click()
    record = json.loads(download.value.path().read_text())["pages"][0]
    assert record["original"] == prediction
    assert record["recovery"] == kind and record["raw_text"] == recovery["raw_text"]


def test_same_backbone_pair_run_keeps_raw_answer_and_model_identity(page: Page):
    name = "Qwen/Qwen2.5-VL-3B-Instruct"
    base = {"provider": "local", "name": name, "revision": "rev", "id": "base", "engine": "base"}
    tuned = dict(base, id="qlora", engine="qlora", adapter_sha256="a" * 64, adapter_epoch=1)
    health = {"ready": True, "provider": "local", "engine": "qlora", "default_model": "qlora",
              "models": [tuned, base]}
    page.route("**/api/v1/health", lambda route: route.fulfill(json=health))
    raw = '<img src=x onerror="throw Error()">\n{"defects":[]}'
    calls = []

    def infer(route):
        body = route.request.post_data_buffer
        assert b'left_group' in body
        calls.append("base" if b'\r\nbase\r\n' in body else "qlora")
        if calls[-1] == "base":
            route.fulfill(status=502, json={"error": {"code": "INVALID_OUTPUT", "message": "未通过格式校验。\n" + raw}})
        else:
            assert b'\r\nqlora\r\n' in body
            data = json.loads((FIXTURES_DIR / "valid_single_response.json").read_text())
            data.update(engine="qlora", rule="left_group")
            route.fulfill(json=data)

    page.route("**/api/v1/audit", infer)
    page.reload()
    expect(page).to_have_title("UI-Audit · 同一底座微调对比")
    before = page.get_by_role("button", name="微调前", exact=True)
    after = page.get_by_role("button", name="微调后", exact=True)
    expect(after).to_have_attribute("aria-pressed", "true")
    page.locator("#fileInput").set_input_files(FIXTURES_DIR / "button.png")
    expect(page.locator("#runBothBtn")).to_be_visible()
    before.click()
    page.locator("#ruleLeftGroup").check()
    after.click()
    expect(page.locator("#ruleLeftGroup")).to_be_checked()
    page.locator("#runBothBtn").click()
    expect(page.locator("#statusCard.is-defects")).to_be_visible()
    expect(page.locator("#statusDetail")).to_contain_text("微调前")
    page.locator("#approve").click()
    before.click()
    expect(page.locator("#rawAnswer")).to_be_visible()
    assert page.locator("#rawText").text_content() == raw
    expect(page.locator("#rawText img")).to_have_count(0)
    expect(page.locator("#bboxOverlay .bbox-rect")).to_have_count(0)
    expect(page.locator("#numDefects")).to_have_text("—")
    for mode in ["base", "qlora"]:
        if mode == "qlora":
            after.click()
            expect(page.locator("#reviewed")).to_have_text("1 / 1")
            expect(page.locator("#rawAnswer")).to_be_hidden()
        page.locator("#outBtn").click()
        with page.expect_download() as event:
            page.locator("#reviewJson").click()
        record = json.loads(event.value.path().read_text(encoding="utf-8"))["pages"][0]
        assert record["model_id"] == mode and record["rule"] == "left_group"
        if mode == "base":
            assert record["raw_text"] == raw and "adapter_sha256" not in record and "original" not in record
        else:
            assert record["adapter_sha256"] == "a" * 64 and record["adapter_epoch"] == 1
            assert "raw_text" not in record and record["reviews"][0]["decision"] == "approve"
    assert calls == ["base", "qlora"]


def test_local_switch_requires_verified_matching_pair(page: Page):
    base = {"provider": "local", "name": "qwen", "engine": "base", "id": "base"}
    tuned = dict(base, engine="qlora", id="qlora")
    health = {"ready": True, "provider": "local", "engine": "qlora", "default_model": "qlora"}
    page.route("**/api/v1/health", lambda route: route.fulfill(json=health))
    for models in [[tuned], [tuned, base], [dict(tuned, adapter_sha256="a" * 64, name="other"), base]]:
        health["models"] = models
        page.reload()
        expect(page.locator("#engineBadge")).to_have_text("QLoRA")
        expect(page.locator("#modelSwitch")).to_be_hidden()


def test_busy_slot_waits_then_resumes_same_model_without_reuploading_while_busy(page: Page):
    model = {"provider": "local", "name": "qwen", "engine": "base", "id": "base"}
    health = {"ready": True, "provider": "local", "engine": "qlora", "default_model": "qlora",
              "models": [model, dict(model, engine="qlora", id="qlora", adapter_sha256="a" * 64)]}
    calls, probes = [], []

    def status(route):
        probes.append(True)
        route.fulfill(json=dict(health, busy=bool(calls) and len(probes) < 2))

    def audit(route):
        calls.append(route.request.post_data_buffer)
        if len(calls) == 1:
            probes.clear()
            route.fulfill(status=429, json={"error": {"code": "ENGINE_BUSY", "message": "推理队列正忙。"}})
        else:
            data = json.loads((FIXTURES_DIR / "valid_single_response.json").read_text())
            route.fulfill(json=dict(data, engine="qlora"))

    page.route("**/api/v1/health", status)
    page.route("**/api/v1/audit", audit)
    page.reload()
    page.locator("#fileInput").set_input_files(FIXTURES_DIR / "button.png")
    page.locator("#runAuditBtn").click()
    expect(page.locator("#statusTitle")).to_contain_text("自动继续", timeout=2500)
    expect(page.locator("#retryAuditBtn")).to_be_hidden()
    expect(page.locator('[data-model="base"]')).to_be_disabled()
    expect(page.locator("#statusCard.is-defects")).to_be_visible(timeout=6500)
    assert len(calls) == 2 and len(probes) >= 2
    assert all(b"\r\nqlora\r\n" in body for body in calls)
    expect(page.locator("#source")).to_contain_text("微调后")


def test_cancelling_wait_does_not_submit_a_late_audit(page: Page):
    calls = []

    def busy(route):
        calls.append(route.request.url)
        route.fulfill(status=429, json={"error": {"code": "ENGINE_BUSY", "message": "推理队列正忙。"}})

    page.route("**/api/v1/audit", busy)
    page.locator("#fileInput").set_input_files(FIXTURES_DIR / "button.png")
    page.locator("#runAuditBtn").click()
    expect(page.locator("#statusTitle")).to_contain_text("自动继续", timeout=2500)
    page.locator("#cancelAuditBtn").click()
    expect(page.locator("#statusTitle")).to_have_text("已取消")
    page.unroute("**/api/v1/audit")
    page.locator("#retryAuditBtn").click()
    expect(page.locator("#statusCard.is-defects")).to_be_visible()
    assert len(calls) == 1
