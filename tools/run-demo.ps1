param([switch]$SmokeTest)
$ErrorActionPreference = 'Stop'
$projectPath = Split-Path -Parent $PSScriptRoot
Push-Location $projectPath
try {
  if (!(Test-Path -LiteralPath 'backend/.env')) {
    throw 'Create backend/.env from backend/.env.example, fill your settings, then retry.'
  }
  if (!(Get-Command docker -ErrorAction SilentlyContinue)) {
    throw 'Docker Desktop is required. Start Docker Desktop, then retry.'
  }
  docker compose config --quiet
  if ($LASTEXITCODE -ne 0) { throw 'The startup configuration is invalid.' }
  docker compose up -d --build --wait
  if ($LASTEXITCODE -ne 0) { throw 'Startup failed. Check the message above and make sure Docker Desktop is running.' }
  if ($SmokeTest) {
    $health = Invoke-RestMethod 'http://localhost:3000/api/v1/health'
    $page = Invoke-WebRequest 'http://localhost:5173' -UseBasicParsing
    if (!$health.success -or $page.StatusCode -ne 200) { throw 'The app did not pass the readiness check.' }
    Write-Host 'App readiness check passed.'
  }
  Write-Host 'SmartOrder: http://localhost:5173'
  Write-Host 'Backend settings: backend/.env'
  Write-Host 'After editing .env, run START_DEMO.bat again to apply the settings.'
  Write-Host 'To stop the app, run: docker compose stop'
} finally {
  Pop-Location
}
