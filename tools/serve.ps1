param([int]$Port = 8080)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root

try {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host 'Node.js не найден. Установите Node 18+ и повторите.' -ForegroundColor Red
    exit 1
  }

  # адрес печатает сам serve.mjs: порт может сместиться, если 8080 занят
  node tools/serve.mjs $Port
}
finally {
  Pop-Location
}
