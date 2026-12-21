param(
  [Parameter(Mandatory = $true)]
  [string]$PayloadBase64,
  [Parameter(Mandatory = $true)]
  [string]$SpoolPath
)

# Plugin-owned interactive notification surface. It is a small per-notification
# WPF window (no browser, network, modules, or administrator rights). Buttons
# and the text box write one correlation-checked result line back to the Host
# plugin, which owns the pending DSH request and validates the receipt.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase

$script:Payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64)) | ConvertFrom-Json
$script:Spool = $SpoolPath
$script:Settled = $false
$script:Window = $null
$script:TextBox = $null

function Get-Brush([string]$hex) {
  return [System.Windows.Media.BrushConverter]::new().ConvertFromString($hex)
}

function Write-Result([string]$action) {
  if ($script:Settled) { return }
  $value = $null
  if ($action -eq 'submit' -and $script:TextBox -ne $null) {
    $value = [string]$script:TextBox.Text
    if ([string]::IsNullOrWhiteSpace($value) -or $value.IndexOf([char]0) -ge 0) {
      # A blank send is not an answer. Keep the card open so the user can type.
      try { [System.Media.SystemSounds]::Beep.Play() } catch { }
      [void]$script:TextBox.Focus()
      return
    }
  }
  $script:Settled = $true
  $event = [ordered]@{
    schema = 2
    type = 'popup-action'
    id = [string]$script:Payload.id
    tag = [string]$script:Payload.tag
    nonce = [string]$script:Payload.nonce
    action = $action
    input = $value
    at = [DateTime]::UtcNow.ToString('o')
  }
  $line = ($event | ConvertTo-Json -Compress -Depth 4) + "`n"
  $encoding = New-Object System.Text.UTF8Encoding($false)
  [IO.File]::AppendAllText($script:Spool, $line, $encoding)
  try { if ($script:Window -ne $null) { $script:Window.Close() } } catch { }
}

function New-ActionButton([string]$label, [string]$actionId, [string]$style) {
  $button = New-Object System.Windows.Controls.Button
  $button.Content = $label
  $button.Tag = $actionId
  $button.MinWidth = 84
  $button.Height = 34
  $button.Padding = New-Object System.Windows.Thickness(14, 0, 14, 0)
  $button.Margin = New-Object System.Windows.Thickness(8, 0, 0, 0)
  $button.FontSize = 13
  $button.FontFamily = New-Object System.Windows.Media.FontFamily('Microsoft YaHei UI, Segoe UI')
  $button.Cursor = [System.Windows.Input.Cursors]::Hand
  $button.BorderThickness = New-Object System.Windows.Thickness(1)
  if ($style -eq 'success') {
    $button.Background = Get-Brush '#2563EB'
    $button.Foreground = Get-Brush '#FFFFFF'
    $button.BorderBrush = Get-Brush '#1D4ED8'
    $button.FontWeight = [System.Windows.FontWeights]::SemiBold
  } elseif ($style -eq 'destructive' -or $style -eq 'critical' -or $style -eq 'danger') {
    $button.Background = Get-Brush '#FFF1F2'
    $button.Foreground = Get-Brush '#BE123C'
    $button.BorderBrush = Get-Brush '#FDA4AF'
  } else {
    $button.Background = Get-Brush '#FFFFFF'
    $button.Foreground = Get-Brush '#334155'
    $button.BorderBrush = Get-Brush '#CBD5E1'
  }
  $button.Add_Click({
    param($sender, $eventArgs)
    Write-Result ([string]$sender.Tag)
  })
  return $button
}

$window = New-Object System.Windows.Window
$script:Window = $window
$window.Width = 408
$window.SizeToContent = [System.Windows.SizeToContent]::Height
$window.WindowStyle = [System.Windows.WindowStyle]::None
$window.AllowsTransparency = $true
$window.Background = [System.Windows.Media.Brushes]::Transparent
$window.ResizeMode = [System.Windows.ResizeMode]::NoResize
$window.ShowInTaskbar = $false
$window.Topmost = $true
$window.ShowActivated = $false
$window.UseLayoutRounding = $true
$window.SnapsToDevicePixels = $true
$window.FontFamily = New-Object System.Windows.Media.FontFamily('Microsoft YaHei UI, Segoe UI')
$window.Title = [string]$script:Payload.title

$card = New-Object System.Windows.Controls.Border
$card.Margin = New-Object System.Windows.Thickness(12)
$card.Padding = New-Object System.Windows.Thickness(20, 15, 20, 18)
$card.CornerRadius = New-Object System.Windows.CornerRadius(16)
$card.Background = Get-Brush '#FCFDFF'
$card.BorderBrush = Get-Brush '#CBD5E1'
$card.BorderThickness = New-Object System.Windows.Thickness(1)
$shadow = New-Object System.Windows.Media.Effects.DropShadowEffect
$shadow.BlurRadius = 22
$shadow.ShadowDepth = 4
$shadow.Direction = 270
$shadow.Opacity = 0.24
$shadow.Color = [System.Windows.Media.Colors]::Black
$card.Effect = $shadow
$window.Content = $card

$stack = New-Object System.Windows.Controls.StackPanel
$card.Child = $stack

$header = New-Object System.Windows.Controls.Grid
$header.ColumnDefinitions.Add((New-Object System.Windows.Controls.ColumnDefinition -Property @{ Width = [System.Windows.GridLength]::new(1, [System.Windows.GridUnitType]::Star) }))
$header.ColumnDefinitions.Add((New-Object System.Windows.Controls.ColumnDefinition -Property @{ Width = [System.Windows.GridLength]::Auto }))
$headingPanel = New-Object System.Windows.Controls.StackPanel
$headingPanel.Orientation = [System.Windows.Controls.Orientation]::Horizontal
$headingPanel.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
$dot = New-Object System.Windows.Shapes.Ellipse
$dot.Width = 9
$dot.Height = 9
$dot.Fill = Get-Brush '#2563EB'
$dot.Margin = New-Object System.Windows.Thickness(0, 1, 9, 0)
$dot.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
[void]$headingPanel.Children.Add($dot)
$heading = New-Object System.Windows.Controls.TextBlock
$heading.Text = [string]$script:Payload.title
$heading.FontSize = 18
$heading.FontWeight = [System.Windows.FontWeights]::SemiBold
$heading.Foreground = Get-Brush '#0F172A'
$heading.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
$heading.TextTrimming = [System.Windows.TextTrimming]::CharacterEllipsis
[void]$headingPanel.Children.Add($heading)
[System.Windows.Controls.Grid]::SetColumn($headingPanel, 0)
[void]$header.Children.Add($headingPanel)

$close = New-Object System.Windows.Controls.Button
$close.Content = [string][char]0x00D7
$close.ToolTip = 'Later in DSH'
$close.Width = 28
$close.Height = 28
$close.Padding = New-Object System.Windows.Thickness(0)
$close.FontSize = 18
$close.Foreground = Get-Brush '#64748B'
$close.Background = [System.Windows.Media.Brushes]::Transparent
$close.BorderThickness = New-Object System.Windows.Thickness(0)
$close.Cursor = [System.Windows.Input.Cursors]::Hand
$close.Add_Click({ Write-Result 'dismiss' })
[System.Windows.Controls.Grid]::SetColumn($close, 1)
[void]$header.Children.Add($close)
[void]$stack.Children.Add($header)

$body = New-Object System.Windows.Controls.TextBlock
$body.Text = [string]$script:Payload.body
$body.FontSize = 14
$body.LineHeight = 22
$body.Foreground = Get-Brush '#1E293B'
$body.TextWrapping = [System.Windows.TextWrapping]::Wrap
$body.Margin = New-Object System.Windows.Thickness(0, 10, 0, 12)
[void]$stack.Children.Add($body)

$inputSpec = $script:Payload.input
if ($inputSpec -ne $null) {
  $inputGrid = New-Object System.Windows.Controls.Grid
  $inputGrid.ColumnDefinitions.Add((New-Object System.Windows.Controls.ColumnDefinition -Property @{ Width = [System.Windows.GridLength]::new(1, [System.Windows.GridUnitType]::Star) }))
  $inputGrid.ColumnDefinitions.Add((New-Object System.Windows.Controls.ColumnDefinition -Property @{ Width = [System.Windows.GridLength]::Auto }))
  $boxHost = New-Object System.Windows.Controls.Grid
  $textBox = New-Object System.Windows.Controls.TextBox
  $script:TextBox = $textBox
  $textBox.Height = 38
  $textBox.FontSize = 14
  $textBox.VerticalContentAlignment = [System.Windows.VerticalAlignment]::Center
  $textBox.Padding = New-Object System.Windows.Thickness(10, 0, 10, 0)
  $textBox.Background = Get-Brush '#FFFFFF'
  $textBox.Foreground = Get-Brush '#0F172A'
  $textBox.BorderBrush = Get-Brush '#94A3B8'
  $textBox.BorderThickness = New-Object System.Windows.Thickness(1)
  $textBox.MaxLength = 4000
  [void]$inputGrid.Children.Add($textBox)
  $watermark = New-Object System.Windows.Controls.TextBlock
  $watermark.Text = [string]$inputSpec.placeholder
  $watermark.FontSize = 13
  $watermark.Foreground = Get-Brush '#94A3B8'
  $watermark.Margin = New-Object System.Windows.Thickness(11, 0, 8, 0)
  $watermark.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
  $watermark.IsHitTestVisible = $false
  [void]$inputGrid.Children.Add($watermark)
  $textBox.Add_TextChanged({
    param($sender, $eventArgs)
    $watermark.Visibility = if ($sender.Text.Length -eq 0) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
  })
  $textBox.Add_KeyDown({
    param($sender, $eventArgs)
    if ($eventArgs.Key -eq [System.Windows.Input.Key]::Enter -and ($eventArgs.KeyboardDevice.Modifiers -band [System.Windows.Input.ModifierKeys]::Shift) -eq 0) {
      $eventArgs.Handled = $true
      Write-Result 'submit'
    }
  })
  [System.Windows.Controls.Grid]::SetColumn($inputGrid, 0)
  [void]$stack.Children.Add($inputGrid)
  $sendHandler = {
    param($sender, $eventArgs)
    Write-Result 'submit'
  }
  $send = New-ActionButton ([string]$inputSpec.button) 'submit' 'success'
  $send.Add_Click($sendHandler)
  [System.Windows.Controls.Grid]::SetColumn($send, 1)
  [void]$inputGrid.Children.Add($send)
}

$actions = @($script:Payload.actions)
if ($actions.Count -gt 0) {
  $actionRow = New-Object System.Windows.Controls.StackPanel
  $actionRow.Orientation = [System.Windows.Controls.Orientation]::Horizontal
  $actionRow.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Right
  $actionRow.Margin = New-Object System.Windows.Thickness(0, 12, 0, 0)
  foreach ($action in @($actions | Where-Object { $_.style -ne 'success' })) {
    [void]$actionRow.Children.Add((New-ActionButton ([string]$action.label) ([string]$action.id) ([string]$action.style)))
  }
  foreach ($action in @($actions | Where-Object { $_.style -eq 'success' })) {
    [void]$actionRow.Children.Add((New-ActionButton ([string]$action.label) ([string]$action.id) ([string]$action.style)))
  }
  [void]$stack.Children.Add($actionRow)
}

$window.Add_ContentRendered({
  try {
    $area = [System.Windows.SystemParameters]::WorkArea
    $window.Left = [Math]::Max($area.Left, $area.Right - $window.ActualWidth - 8)
    $window.Top = [Math]::Max($area.Top, $area.Bottom - $window.ActualHeight - 8)
  } catch { }
})
$window.Add_Activated({
  try { if ($script:TextBox -ne $null) { [void]$script:TextBox.Focus() } } catch { }
})

$script:Expiry = New-Object System.Windows.Threading.DispatcherTimer
$script:Expiry.Interval = [TimeSpan]::FromMilliseconds([Math]::Max(3000, [int]$script:Payload.timeoutMs))
$script:Expiry.Add_Tick({
  $script:Expiry.Stop()
  Write-Result 'expire'
})
$script:Expiry.Start()

try {
  [void]$window.ShowDialog()
} catch {
  try {
    $encoding = New-Object System.Text.UTF8Encoding($false)
    [IO.File]::WriteAllText((Join-Path (Split-Path -Parent $SpoolPath) 'popup-error.log'), ($_ | Out-String), $encoding)
  } catch { }
  exit 1
}
