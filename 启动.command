#!/bin/bash
# 通用评测平台 · 一键启动
# 双击本文件即可在浏览器中打开评测平台

cd "$(dirname "$0")" || exit 1

FILE="评测平台Demo.html"
PORT=8899

if [ ! -f "$FILE" ]; then
  echo "错误：找不到 $FILE"
  echo "请确认本脚本与 $FILE 在同一个文件夹内"
  read -r -p "按回车键退出..."
  exit 1
fi

echo "================================================"
echo "  通用评测平台 · 交互演示 v49"
echo "================================================"
echo ""
echo "正在启动本地服务 http://127.0.0.1:$PORT"
echo ""

# 确保端口干净
OLD_PID=$(lsof -ti:$PORT 2>/dev/null)
if [ -n "$OLD_PID" ]; then
  echo "端口 $PORT 已被占用，正在释放..."
  kill -9 "$OLD_PID" 2>/dev/null
  sleep 1
fi

# 后台启动服务
python3 -m http.server $PORT --bind 127.0.0.1 >/tmp/ge_server.log 2>&1 &
SERVER_PID=$!
sleep 2

if ! kill -0 $SERVER_PID 2>/dev/null; then
  echo "服务启动失败，改用直接打开文件的方式"
  open "$FILE"
  exit 0
fi

echo "服务已启动 (PID $SERVER_PID)"
echo "访问地址：http://127.0.0.1:$PORT/$(python3 -c "import urllib.parse;print(urllib.parse.quote('$FILE'))")"
echo ""
echo "浏览器已打开。关闭此终端窗口即停止服务。"
echo "================================================"

open "http://127.0.0.1:$PORT/$(python3 -c "import urllib.parse;print(urllib.parse.quote('$FILE'))")"

# 保持服务运行，Ctrl+C 退出
trap "echo ''; echo '正在停止服务...'; kill $SERVER_PID 2>/dev/null; echo '已停止'; exit 0" INT TERM
wait $SERVER_PID
