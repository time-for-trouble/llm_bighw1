#!/bin/zsh
# Use the GPU host's cached model and adapter. Keep the training checkout untouched.
set -euo pipefail
cd "${0:A:h}"
port=${UI_AUDIT_PORT:-8011}
url="http://127.0.0.1:$port"
if [[ ! -f .env.ssh ]]; then
  echo "缺少 .env.ssh，请按 README 的服务器微调对比说明配置 SSH。"
  exit 1
fi

open_workbench() {
  echo "Qwen 微调对比已就绪  $url"
  if [[ ${UI_AUDIT_NO_OPEN:-0} != 1 ]]; then
    /usr/bin/open "$url/"
  fi
}
check_workbench() {
  local health
  health=$(/usr/bin/curl --noproxy '*' -fs --max-time 10 "$url/api/v1/health") || return 1
  [[ $health == *'"ready":true'* && $health == *'"provider":"local"'* &&
     $health == *'"id":"base"'* && $health == *'"id":"qlora"'* &&
     $health == *'"adapter_sha256":"'* ]]
}
if check_workbench; then
  open_workbench
  exit 0
fi
if /usr/sbin/lsof -nP -t -iTCP:$port -sTCP:LISTEN >/dev/null 2>&1; then
  echo "端口 $port 已占用，请关闭旧的对比窗口或设置 UI_AUDIT_PORT。"
  exit 1
fi

tmp=$(mktemp -d /tmp/ui-audit-client.XXXXXXXX)
conn=(/usr/bin/ssh -F .env.ssh -S "$tmp/ssh" -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ConnectTimeout=10)
remote=''
watcher=''
cleanup() {
  if [[ -n $watcher ]]; then kill "$watcher" 2>/dev/null || true; fi
  if [[ -S $tmp/ssh ]]; then
    if [[ $remote == /tmp/ui-audit.[[:alnum:]]## ]]; then
      "${conn[@]}" -o BatchMode=yes ui-audit "rm -rf -- '$remote'" || true
    fi
    "${conn[@]}" -O exit ui-audit 2>/dev/null || true
  fi
  rmdir "$tmp" 2>/dev/null || true
}
setopt extendedglob
trap cleanup EXIT
echo "正在连接训练服务器。密码由 SSH 读取，输入时不会显示。"
remote=$("${conn[@]}" -o ControlMaster=auto -o ControlPersist=30s ui-audit \
  'test -s "$HOME/llm_bighw1/runs/qlora-v1/best/adapter_model.safetensors" &&
   test -x /opt/miniconda3/envs/ui-audit/bin/python && mktemp -d /tmp/ui-audit.XXXXXXXX') || {
  echo "请检查 SSH 连接、ui-audit 环境和服务器上的 runs/qlora-v1/best。"
  exit 1
}
[[ $remote == /tmp/ui-audit.[[:alnum:]]## ]] || { echo "无法创建临时运行目录。"; exit 1; }

# Only tracked application files and demo cases. No .env, Git metadata or local weights.
echo "正在同步工作台和案例库…"
git ls-files -z -- app contracts model configs/model agent-a/demo/cases |
  COPYFILE_DISABLE=1 tar --no-xattrs -czf - --null -T - |
  "${conn[@]}" ui-audit "tar -xzf - -C '$remote'"
"${conn[@]}" -O forward -L "127.0.0.1:$port:$remote/audit.sock" ui-audit
echo "正在加载 Qwen2.5-VL-3B 和 QLoRA。请保留窗口，按 Ctrl+C 退出并释放显存。"
(
  for i in {1..120}; do
    sleep 1
    if "${conn[@]}" -n -o BatchMode=yes ui-audit "test -S '$remote/audit.sock'"; then
      if check_workbench; then
        open_workbench
      else
        echo "模型未就绪，请查看 $url/api/v1/health 并检查权重与显存。"
      fi
      exit
    fi
  done
  echo "模型加载超时，请检查服务器日志。"
) &
watcher=$!
# A terminal hangup also stops the remote GPU process. No TCP listener on the server.
"${conn[@]}" -tt ui-audit "cd '$remote' &&
  export HF_HUB_OFFLINE=1 UI_AUDIT_PROVIDER=local UI_AUDIT_ENGINE=qlora \
    UI_AUDIT_MODEL_MODULE=model.local_runtime UI_AUDIT_OFFER_OPENROUTER=0 \
    UI_AUDIT_ADAPTER=\$HOME/llm_bighw1/runs/qlora-v1/best UI_AUDIT_TIMEOUT_SECONDS=120 &&
  exec /opt/miniconda3/envs/ui-audit/bin/python -m uvicorn app.main:app --uds audit.sock --no-access-log"
