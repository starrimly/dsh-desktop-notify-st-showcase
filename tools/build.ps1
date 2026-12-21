$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$focus = Join-Path $PSScriptRoot 'dsh-window.exe'
$project = Join-Path $root 'winui\DshNotifyCard\DshNotifyCard.csproj'
$output = Join-Path $PSScriptRoot 'winui'

& $compiler /nologo /target:exe /platform:x64 /optimize+ "/out:$focus" (Join-Path $PSScriptRoot 'WindowFocus.cs')
if ($LASTEXITCODE -ne 0) { throw 'WindowFocus build failed' }
dotnet publish $project -c Release -r win-x64 -p:Platform=x64 --no-self-contained -o $output
if ($LASTEXITCODE -ne 0) { throw 'WinUI publish failed' }
foreach ($name in 'DshNotifyCard.exe','Microsoft.UI.Xaml.dll','Microsoft.WindowsAppRuntime.dll') {
    if (-not (Test-Path -LiteralPath (Join-Path $output $name))) { throw "Missing $name" }
}
