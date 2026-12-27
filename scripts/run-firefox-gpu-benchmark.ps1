param(
  [Parameter(Mandatory=$true)][string]$NodeExe,
  [string]$Dtypes = 'fp32,q8',
  [ValidateSet(0,1,2,4)][int]$WasmThreads = 0,
  [ValidateSet(1,2,3,4)][int]$Workers = 2,
  [switch]$WarmFlow,
  [switch]$Throughput,
  [switch]$ParallelFlow,
  [switch]$Preprocessing,
  [switch]$Profile,
  [switch]$Lstm,
  [switch]$LstmAudio,
  [switch]$LstmValidation,
  [switch]$OptimizedProfile,
  [switch]$Edge,
  [switch]$Readback,
  [switch]$CaptureShaders,
  [switch]$PumpReadbacks,
  [switch]$ComparePump,
  [switch]$CompareConv,
  [string]$OutputName = 'gpu-benchmark.json'
)
$ErrorActionPreference = 'Stop'
$running = @(Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'node.exe' -and ($_.CommandLine -like '*run-firefox-gpu-benchmark.mjs*' -or $_.CommandLine -like '*run-firefox-warm-flow.mjs*' -or $_.CommandLine -like '*run-firefox-throughput.mjs*' -or $_.CommandLine -like '*run-firefox-preprocessing.mjs*' -or $_.CommandLine -like '*run-firefox-profile.mjs*' -or $_.CommandLine -like '*run-firefox-lstm.mjs*')
})
if ($running.Count -gt 0) {
  throw "A benchmark is already running (PID $($running.ProcessId -join ',')). Wait for it to finish."
}
if ($OutputName -notmatch '^[a-zA-Z0-9_-]+\.json$') { throw 'OutputName must be a simple JSON filename.' }
$root = Split-Path $PSScriptRoot -Parent
$env:FIREFOX_EXECUTABLE = Join-Path $env:ProgramFiles 'Mozilla Firefox\firefox.exe'
$env:GPU_BENCH_DTYPES = $Dtypes
$env:GPU_BENCH_WORKERS = [string]$Workers
$env:GPU_BENCH_COMPARE_CONV = if ($CompareConv) { '1' } else { '0' }
$env:GPU_BENCH_COMPARE_PUMP = if ($ComparePump) { '1' } else { '0' }
$env:GPU_BENCH_PUMP_READBACKS = if ($PumpReadbacks) { '1' } else { '0' }
$env:GPU_BENCH_READBACK = if ($Readback) { '1' } else { '0' }
$env:GPU_BENCH_CAPTURE_SHADERS = if ($CaptureShaders) { '1' } else { '0' }
$env:GPU_BENCH_EDGE_EXECUTABLE = if ($Edge) { Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe' } else { '' }
$env:GPU_BENCH_WASM_THREADS = [string]$WasmThreads
$env:GPU_BENCH_OPTIMIZED = if ($OptimizedProfile) { '1' } else { '0' }
$env:GPU_BENCH_LSTM_VALIDATION = if ($LstmValidation) { '1' } else { '0' }
$env:GPU_BENCH_LSTM_AUDIO = if ($LstmAudio) { '1' } else { '0' }
$env:GPU_BENCH_PARALLEL_FLOW = if ($ParallelFlow) { '1' } else { '0' }
$outputDir = Join-Path $root 'bench-results'
New-Item -ItemType Directory -Force $outputDir | Out-Null
$env:GPU_BENCH_OUTPUT = Join-Path $outputDir $OutputName
$script = if ($Lstm -or $LstmAudio -or $LstmValidation) { 'run-firefox-lstm.mjs' } elseif ($Profile -or $OptimizedProfile -or $Readback) { 'run-firefox-profile.mjs' } elseif ($Preprocessing) { 'run-firefox-preprocessing.mjs' } elseif ($Throughput) { 'run-firefox-throughput.mjs' } elseif ($WarmFlow -or $ParallelFlow) { 'run-firefox-warm-flow.mjs' } else { 'run-firefox-gpu-benchmark.mjs' }
& $NodeExe (Join-Path $PSScriptRoot $script)
exit $LASTEXITCODE
