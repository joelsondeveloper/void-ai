#!/bin/bash
# The CPU of the bubble in each state, on the connected phone (about a minute). Needs the debug app installed, the bubble
# on, and another app in front with the screen on. It opens no microphone and sends nothing.
#   bash android-link/measure-bubble.sh
export MSYS_NO_PATHCONV=1
adb="${ADB:-adb}"; app=com.voidai.link; seconds=12
pid=$("$adb" shell pidof $app | tr -d '\r')
[ -n "$pid" ] || { echo "O app não está aberto: ligue a bolinha primeiro."; exit 1; }
ticks() { "$adb" shell run-as $app cat /proc/$pid/stat | tr -d '\r' | awk '{print $14+$15}'; }
frames() { "$adb" shell dumpsys gfxinfo $app | tr -d '\r' | awk '/Total frames rendered/{print $4; exit}'; }
mood() { "$adb" shell am broadcast -n $app/.MoodReceiver --es mode "$1" > /dev/null; }
trap 'mood OFF' EXIT
"$adb" shell dumpsys battery | grep -E "level|temperature" | tr -d '\r'
for mode in OFF LISTEN THINK SPEAK; do
  mood $mode; sleep 2
  cpu=$(ticks); drawn=$(frames); sleep $seconds
  # 100 ticks per second: the share of one core.
  echo "$mode: $(( ($(ticks) - cpu) * 10 / seconds ))/10 % de um núcleo, $(( ($(frames) - drawn) / seconds )) quadros/s"
done
