$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
$oldPath = $env:PYTHONPATH
try {
    $python = @(
        "$PSScriptRoot\.venv\Scripts\python.exe"
        "$HOME\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
    ) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (!$python) { $python = (Get-Command python -CommandType Application).Source }
    if (Test-Path .venv/packages) { $env:PYTHONPATH = "$PSScriptRoot\.venv\packages" }
    & $python -m tokenview --host 127.0.0.1 --port 8787
    if ($LASTEXITCODE) { throw "TokenView exited with code $LASTEXITCODE" }
} finally {
    $env:PYTHONPATH = $oldPath
    Pop-Location
}
