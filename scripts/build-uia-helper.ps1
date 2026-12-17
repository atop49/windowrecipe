$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $root 'resources\UiaHelper.cs'
$output = Join-Path $root 'resources\UiaHelper.exe'
$framework = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$csc = Join-Path $framework 'csc.exe'
$wpf = Join-Path $framework 'WPF'

if (-not (Test-Path -LiteralPath $csc)) {
  throw "csc.exe not found at $csc. Windows .NET Framework 4.x is required."
}
if (-not (Test-Path -LiteralPath $source)) {
  throw "Source not found: $source"
}

# A running UiaHelper.exe is loaded by the desktop app and would lock the output file.
Get-Process -Name UiaHelper -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 250

& $csc /nologo /target:exe /optimize+ "/out:$output" `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll `
  "/r:$wpf\UIAutomationClient.dll" "/r:$wpf\UIAutomationTypes.dll" "/r:$wpf\WindowsBase.dll" `
  $source
if ($LASTEXITCODE -ne 0) {
  throw "UiaHelper build failed (exit $LASTEXITCODE)"
}
Write-Host "Built $output"
