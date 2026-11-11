#!/usr/bin/env bash
# Exercises auto-deploy.sh against a throwaway origin, clone and stack, with a fake curl, pkill, docker and pip.
#   bash deploy/test-auto-deploy.sh
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
# Everything below writes under $TMP; with it empty the fakes would land in /bin.
[ -n "$TMP" ] && [ -d "$TMP" ] || { echo "no temporary directory"; exit 1; }
trap 'rm -rf "$TMP"' EXIT
failures=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; failures=$((failures + 1)); fi; }

mkdir -p "$TMP/bin" "$TMP/home/miniforge3/bin"
# Fakes that only log: docker, pip and pkill. A fake conda activate stands in for the real one.
for tool in docker pip pkill; do
  printf '#!/usr/bin/env bash\necho "%s $*" >> "$CALLS"\nexit 0\n' "$tool" > "$TMP/bin/$tool"
done
# A fake curl, which auto-deploy.sh asks only for speech's /healthz: refuses while $DOWN exists, lists a session while $BUSY does.
cat > "$TMP/bin/curl" <<'FAKE'
#!/usr/bin/env bash
[ -e "$DOWN" ] && exit 7
if [ -e "$BUSY" ]; then echo '{"status":"ok","model_loaded":true,"diarizer_loaded":true,"sessions":["abc"]}'
else echo '{"status":"ok","model_loaded":true,"diarizer_loaded":true,"sessions":[]}'; fi
FAKE
chmod +x "$TMP/bin/"*
echo ':' > "$TMP/home/miniforge3/bin/activate"
export PATH="$TMP/bin:$PATH" HOME="$TMP/home" CALLS="$TMP/calls.log" DOWN="$TMP/down" BUSY="$TMP/busy"

git init -q -b main "$TMP/work"
cd "$TMP/work"
git config user.email t@t && git config user.name t
mkdir -p deploy speech backend
cp "$HERE/auto-deploy.sh" "$HERE/compose.yaml" "$HERE/run-ngrok.sh" "$HERE/run-speech.sh" deploy/
echo 1 > speech/x && echo 1 > backend/x
git add -A && git commit -q -m one
git clone -q --bare "$TMP/work" "$TMP/origin.git"
git remote add origin "$TMP/origin.git"
git clone -q "$TMP/origin.git" "$TMP/clone"
mkdir -p "$TMP/stack"
export CLONE="$TMP/clone" STACK="$TMP/stack"
run() { bash "$HERE/auto-deploy.sh"; }
push_change() { cd "$TMP/work" && echo "$2" > "$1/x" && git commit -qam "$3" && git push -q origin main; }
head_of_origin() { git --git-dir="$TMP/origin.git" rev-parse main; }
merged() { [ "$(git -C "$CLONE" rev-parse HEAD)" = "$(head_of_origin)" ]; }

# Speech changed and a session runs: held, not merged, and the next pass tries again.
touch "$BUSY"; : > "$CALLS"
push_change speech a "speech change"
run; rc=$?
check "speech change + busy exits 0" '[ "$rc" -eq 0 ]'
check "speech change + busy is not merged" '! merged'
check "speech change + busy logs the hold" 'grep -q "holding: speech has running sessions" "$STACK/deploy.log"'
check "speech change + busy does not restart speech" '! grep -q pkill "$CALLS"'

# Speech unreachable: no hold.
touch "$DOWN"; run
check "speech change + unreachable is merged" 'merged'
check "speech change + unreachable restarts speech" 'grep -q pkill "$CALLS"'
rm -f "$DOWN"

# [deploy-now] goes through while busy.
: > "$CALLS"
push_change speech b "urgent [deploy-now]"
run
check "speech change + busy + [deploy-now] is merged" 'merged'
check "speech change + busy + [deploy-now] restarts speech" 'grep -q pkill "$CALLS"'

# Idle.
rm -f "$BUSY"; : > "$CALLS"
push_change speech c "idle change"
run
check "speech change + idle is merged" 'merged'
check "speech change + idle restarts speech" 'grep -q pkill "$CALLS"'

# A change outside speech/ is not held.
touch "$BUSY"; : > "$CALLS"
push_change backend d "backend change"
run
check "non-speech change + busy is merged" 'merged'
check "non-speech change + busy does not restart speech" '! grep -q pkill "$CALLS"'

[ "$failures" = 0 ] && echo "all passed" || { echo "$failures failed"; exit 1; }
