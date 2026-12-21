#!/usr/bin/env bash
# E6 fail-closed runner: compiled SPP WASM must exist, load, and execute.
# Skipped or missing built-WASM tests are a failure. No signing or broadcast.
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

unset SOLANYM_TESTNET_LIVE \
  SOLANYM_TESTNET_LIVE_FUND \
  SOLANYM_TESTNET_LIVE_SEND \
  SOLANYM_TESTNET_READ_ADDRESS \
  VITE_NYM_LIVE_SMOKE_AUTHORIZED

if [ -z "${SPP_SDK_ROOT:-}" ]; then
  echo "SPP_SDK_ROOT is required for E6 built-WASM tests" >&2
  exit 1
fi

SDK="$SPP_SDK_ROOT"
MANIFEST="$ROOT/packages/wallet-core/src/stellar/spp/nethermind/spp-runtime-manifest.json"
LOG_DIR="${E6_LOG_DIR:-${RUNNER_TEMP:-/tmp}/e6-logs}"
mkdir -p "$LOG_DIR"

python3 - "$SDK" "$MANIFEST" <<'PY'
import hashlib, json, sys
from pathlib import Path

sdk, manifest_path = Path(sys.argv[1]), Path(sys.argv[2])
required = (
    "dist/stellar_private_payments_web_bg.wasm",
    "dist/workers/prover-worker-module_bg.wasm",
    "dist/workers/storage-worker-module_bg.wasm",
    "dist/stellar_private_payments_web.js",
    "dist/circuits/circuits.json",
    "SPP_SOURCE_PROVENANCE.json",
)
missing = [rel for rel in required if not (sdk / rel).is_file()]
if missing:
    raise SystemExit("built SPP runtime is missing: " + ", ".join(missing))

manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
wasm_magic = b"\x00asm"
for rel in required[:3]:
    data = (sdk / rel).read_bytes()
    if data[:4] != wasm_magic:
        raise SystemExit(f"{rel} is not a WASM module")
    pin = manifest["files"][rel]
    digest = hashlib.sha256(data).hexdigest()
    if digest != pin["sha256"] or len(data) != pin["size"]:
        raise SystemExit(f"{rel} does not match the versioned manifest pin")
print(f"E6 artifact present at {sdk}")
PY

run_vitest() {
  local package="$1"
  local report="$2"
  shift 2
  pnpm --filter "$package" exec vitest run --reporter=json --outputFile="$report" "$@"
}

EXT_REPORT="$LOG_DIR/e6-extension.json"
CORE_REPORT="$LOG_DIR/e6-wallet-core.json"

run_vitest @solanym/extension "$EXT_REPORT" \
  tests/spp-host/sppBuiltRuntime.test.ts \
  tests/spp-host/sppBuiltWasmCi.test.ts

run_vitest @solanym/wallet-core "$CORE_REPORT" \
  tests/stellar/spp/sppEconomicsBinding.test.ts \
  tests/stellar/spp/sppProvingKeys.test.ts \
  tests/stellar/spp/harness/sppSignerHarness.feasibility.test.ts

python3 - "$EXT_REPORT" "$CORE_REPORT" <<'PY'
import json, sys
from pathlib import Path

required = {
    Path(sys.argv[1]): (
        "built SPP runtime rejects an altered wasm against the committed manifest",
        "built SPP runtime initializes the real wasm and exposes the host API without opening the network",
        "E6 built-WASM SPP runtime fails closed unless the compiled WASM artifacts are present and pin-matched",
        "E6 built-WASM SPP runtime compiles the built main, prover, and storage WASM modules",
        "E6 built-WASM SPP runtime loads the built main WASM and serializes token amounts plus ASP leaves",
        "E6 built-WASM SPP runtime binds packaged Groth16 circuit proving keys and economics field encoding",
    ),
    Path(sys.argv[2]): (
        "SPP signer harness feasibility (offline) PARCIAL: WASM initSync works from local bytes without fetch",
    ),
}

for report_path, names in required.items():
    if not report_path.is_file():
        raise SystemExit(f"missing vitest report {report_path}")
    data = json.loads(report_path.read_text(encoding="utf-8"))
    pending = int(data.get("numPendingTests") or 0)
    todo = int(data.get("numTodoTests") or 0)
    failed = int(data.get("numFailedTests") or 0)
    if pending or todo or failed or data.get("success") is False:
        raise SystemExit(
            f"{report_path.name} failed closed: failed={failed} pending={pending} todo={todo}"
        )
    seen = {}
    skipped = []
    for result in data.get("testResults") or []:
        for assertion in result.get("assertionResults") or []:
            full = assertion.get("fullName") or assertion.get("title") or ""
            status = assertion.get("status")
            seen[full] = status
            if status in ("skipped", "pending", "todo"):
                skipped.append(full)
    if skipped:
        raise SystemExit("E6 built-WASM tests were skipped: " + "; ".join(skipped))
    missing = [name for name in names if seen.get(name) != "passed"]
    if missing:
        raise SystemExit("E6 required tests did not pass: " + "; ".join(missing))
    print(f"{report_path.name}: {data.get('numPassedTests')} passed, 0 skipped")
PY

echo "e6-built-wasm-tests=PASS"
