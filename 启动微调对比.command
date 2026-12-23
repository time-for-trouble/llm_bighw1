#!/bin/zsh
# The workbench runs on this Mac. Only Qwen inference goes to the GPU host.
set -euo pipefail
setopt extendedglob
cd "${0:A:h}"
runtime="$HOME/Library/Caches/UI-Audit"
export PYTHONPYCACHEPREFIX="$runtime/pycache"
python_bin="$runtime/openrouter-py313/bin/python"
if [[ ! -x "$python_bin" ]]; then python_bin=".venv/bin/python"; fi
if [[ ! -x "$python_bin" ]] || ! "$python_bin" -c 'import fastapi, uvicorn, httpx, playwright, multipart, PIL, jsonschema'; then
  echo "请按 README 安装 requirements-app.txt 中的工作台依赖。"
  exit 1
fi
if [[ ! -f .env.ssh ]]; then
  echo "缺少 .env.ssh，请按 README 的服务器微调对比说明配置 SSH。"
  exit 1
fi

open_workbench() {
  echo "Qwen 微调对比已就绪  $url"
  if [[ ${UI_AUDIT_NO_OPEN:-0} != 1 ]]; then /usr/bin/open "$url/"; fi
}
check_workbench() {
  local health
  health=$(/usr/bin/curl --noproxy '*' -fs --max-time 6 "$url/api/v1/health") || return 1
  [[ $health == *'"ready":true'* && $health == *'"transport":"ssh"'* &&
     $health == *'"default_model":"qlora"'* && $health == *'"id":"base"'* &&
     $health == *'"id":"qlora"'* && $health == *'"adapter_sha256":"'* ]]
}
ports=({8000..8010})
if [[ -n ${UI_AUDIT_PORT:-} ]]; then ports=("$UI_AUDIT_PORT"); fi
available=''
for port in "${ports[@]}"; do
  [[ $port == <1-65535> ]] || { echo "UI_AUDIT_PORT 端口无效。"; exit 1; }
  url="http://127.0.0.1:$port"
  if /usr/sbin/lsof -nP -t -iTCP:$port -sTCP:LISTEN >/dev/null 2>&1; then
    if check_workbench; then open_workbench; exit 0; fi
  elif [[ -z $available ]]; then
    available=$port
  fi
done
[[ -n $available ]] || { echo "端口已占用，请设置 UI_AUDIT_PORT。"; exit 1; }
port=$available
url="http://127.0.0.1:$port"
tmp=$(mktemp -d /tmp/ui-audit-client.XXXXXXXX)
conn=(/usr/bin/ssh -F .env.ssh -S "$tmp/ssh" -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ConnectTimeout=12)
remote=''
watcher=''
web=''
cleanup() {
  if [[ -n $watcher ]]; then kill "$watcher" 2>/dev/null || true; fi
  if [[ -n $web ]]; then kill "$web" 2>/dev/null || true; fi
  if [[ -S $tmp/ssh ]]; then
    if [[ $remote == /tmp/ui-audit.[[:alnum:]]## ]]; then
      "${conn[@]}" -o BatchMode=yes ui-audit "rm -rf -- '$remote'" || true
    fi
    "${conn[@]}" -O exit ui-audit 2>/dev/null || true
  fi
  rm -f "$tmp/qwen.sock"
  rmdir "$tmp" 2>/dev/null || true
}
trap cleanup EXIT
echo "正在连接训练服务器。密码由 SSH 读取，输入时不会显示。"
remote=$("${conn[@]}" -o ControlMaster=auto -o ControlPersist=30s ui-audit \
  'test -s "$HOME/llm_bighw1/runs/qlora-v1/best/adapter_model.safetensors" &&
   test -x /opt/miniconda3/envs/ui-audit/bin/python && mktemp -d /tmp/ui-audit.XXXXXXXX') || {
  echo "无法启动 Qwen，请检查服务器是否开机、SSH、ui-audit 环境和 runs/qlora-v1/best。"
  exit 1
}
[[ $remote == /tmp/ui-audit.[[:alnum:]]## ]] || { echo "无法创建临时运行目录。"; exit 1; }

# Explicit list excludes local credentials, gallery answers, Git metadata and weights.
echo "正在同步推理代码…"
COPYFILE_DISABLE=1 tar --no-xattrs -czf - app/{__init__,main,config,engine,errors,cases,compare,image_utils,local_output,mock_engine}.py \
  model/{__init__,data,settings,runtime,local_runtime,qwen_io}.py contracts/{__init__,validator}.py \
  contracts/*.schema.json configs/model/qlora.yaml | "${conn[@]}" ui-audit "tar -xzf - -C '$remote'"
export UI_AUDIT_QWEN_SOCKET="$tmp/qwen.sock"
"${conn[@]}" -O forward -L "$UI_AUDIT_QWEN_SOCKET:$remote/audit.sock" ui-audit

export UI_AUDIT_PROVIDER=ssh UI_AUDIT_ENGINE=qlora UI_AUDIT_TIMEOUT_SECONDS=120
export UI_AUDIT_OFFER_OPENROUTER=0 UI_AUDIT_INFERENCE_ONLY=0
"$python_bin" -m uvicorn app.main:app --host 127.0.0.1 --port "$port" --no-access-log &
web=$!
echo "正在加载 Qwen2.5-VL-3B 和 QLoRA。请保留窗口，按 Ctrl+C 退出并释放显存。"
(
  for i in {1..150}; do
    sleep 1
    if ! kill -0 "$web" 2>/dev/null; then echo "本机工作台启动失败。"; exit 1; fi
    if "${conn[@]}" -n -o BatchMode=yes ui-audit "test -S '$remote/audit.sock'"; then
      if check_workbench; then
        open_workbench
        exit 0
      fi
    fi
  done
  echo "模型未就绪，请查看 $url/api/v1/health 并检查服务器日志。"
) &
watcher=$!
# The remote terminal hangup stops the worker. Neither SSH endpoint opens a GPU TCP port.
"${conn[@]}" -tt ui-audit "cd '$remote' &&
  export HF_HUB_OFFLINE=1 UI_AUDIT_PROVIDER=local UI_AUDIT_ENGINE=qlora \
    UI_AUDIT_MODEL_MODULE=model.local_runtime UI_AUDIT_OFFER_OPENROUTER=0 UI_AUDIT_INFERENCE_ONLY=1 \
    UI_AUDIT_ADAPTER=\$HOME/llm_bighw1/runs/qlora-v1/best UI_AUDIT_TIMEOUT_SECONDS=120 &&
  exec /opt/miniconda3/envs/ui-audit/bin/python -m uvicorn app.main:app --uds audit.sock --no-access-log"
