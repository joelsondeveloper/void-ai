#!/bin/bash
# The cost of the bubble in each state, on the connected phone (about a minute). Needs the debug app installed, the
# bubble on the screen and the screen on. It opens no microphone, sends nothing and touches no other app.
#   ADB=<path to adb> bash android-link/measure-bubble.sh
# Cycles and not only time: with little to do the processor slows down, and the share of time grows for the same work.
export MSYS_NO_PATHCONV=1
adb="${ADB:-adb}"; app=com.voidai.link; seconds=9
[ -n "$("$adb" shell pidof $app)" ] || { echo "O app não está aberto: ligue a bolinha primeiro."; exit 1; }
"$adb" shell dumpsys power | grep -q "mWakefulness=Awake" || { echo "Ligue a tela do celular primeiro."; exit 1; }
frames() { "$adb" shell dumpsys gfxinfo $app | tr -d '\r' | awk '/Total frames rendered/{print $4; exit}'; }
mood() { "$adb" shell am broadcast -n $app/.MoodReceiver --es mode "$1" > /dev/null; }
trap 'mood OFF' EXIT
# A freshly installed app is still being compiled.
mood LISTEN; sleep 12
for mode in OFF LISTEN THINK SPEAK; do
  mood $mode; sleep 2
  drawn=$(frames)
  cost=$("$adb" shell simpleperf stat --app $app --duration $seconds -e cpu-cycles,task-clock 2>&1 | tr -d '\r,' |
    awk -v s=$seconds '/cpu-cycles/{c=$1/s/1e6} /task-clock/{t=$1; sub(/\(ms\)/,"",t); t=t/s/10} END{printf "%.0f milhões de ciclos/s, %.1f%% do tempo de um núcleo", c, t}')
  echo "$mode: $cost, $(( ($(frames) - drawn) / seconds )) quadros/s"
done
