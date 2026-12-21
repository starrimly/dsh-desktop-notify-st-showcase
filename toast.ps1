param(
  [Parameter(Mandatory = $true)]
  [string]$PayloadBase64
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# Windows PowerShell 5.1 projects the WinRT notification types. No module or
# network access is needed; Node passes a UTF-8 JSON payload in base64.
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.UI.Notifications, ContentType = WindowsRuntime]

$json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64))
$payload = $json | ConvertFrom-Json
$duration = if ($payload.duration -eq 'long') { 'long' } else { 'short' }
$title = [System.Security.SecurityElement]::Escape([string]$payload.title)
$body = [System.Security.SecurityElement]::Escape([string]$payload.body)
$appId = [System.Security.SecurityElement]::Escape([string]$payload.appId)

$xmlText = "<toast duration='$duration'><visual><binding template='ToastGeneric'><text>$title</text><text>$body</text></binding></visual></toast>"
$document = [Windows.Data.Xml.Dom.XmlDocument]::new()
$document.LoadXml($xmlText)
$toast = [Windows.UI.Notifications.ToastNotification]::new($document)
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId)
$notifier.Show($toast)
