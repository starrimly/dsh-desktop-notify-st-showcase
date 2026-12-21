using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.UI;
using Microsoft.UI.Composition;
using Microsoft.UI.Composition.SystemBackdrops;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Animation;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.Graphics;
using Windows.ApplicationModel.DataTransfer;
using Windows.System;
using Windows.UI.ViewManagement;
using WinRT;

namespace DshNotifyCard;

public sealed partial class MainWindow : Window
{
    private const int GWL_EXSTYLE = -20;
    private const uint WS_EX_NOACTIVATE = 0x08000000;
    private const uint WS_EX_TOOLWINDOW = 0x00000080;
    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_NOMOVE = 0x0002;
    private const uint SWP_NOZORDER = 0x0004;
    private const uint SWP_NOACTIVATE = 0x0010;
    private const uint SWP_FRAMECHANGED = 0x0020;
    private const uint SWP_SHOWWINDOW = 0x0040;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private static readonly IntPtr HWND_TOPMOST = new(-1);
    private const uint ABM_GETSTATE = 0x00000004;
    private const uint ABS_AUTOHIDE = 0x0000001;

    [StructLayout(LayoutKind.Sequential)]
    private struct MARGINS
    {
        public int cxLeftWidth;
        public int cxRightWidth;
        public int cyTopHeight;
        public int cyBottomHeight;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int left, top, right, bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct APPBARDATA
    {
        public int cbSize;
        public IntPtr hWnd;
        public uint uCallbackMessage;
        public uint uEdge;
        public RECT rc;
        public int lParam;
    }

    [DllImport("user32.dll")]
    private static extern uint GetDpiForWindow(IntPtr hwnd);

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    [DllImport("dwmapi.dll")]
    private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);

    [DllImport("dwmapi.dll")]
    private static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref MARGINS margins);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
    private static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
    private static extern IntPtr SetWindowLongPtr(IntPtr hwnd, int nIndex, IntPtr dwNewLong);

    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder className, int maxCount);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hwnd);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder exeName, ref int size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetProcessTimes(IntPtr process, out long creationTime, out long exitTime, out long kernelTime, out long userTime);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hwnd, IntPtr hwndInsertAfter, int x, int y, int cx, int cy, uint flags);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hwnd);

    [DllImport("shell32.dll")]
    private static extern uint SHAppBarMessage(uint dwMessage, ref APPBARDATA pData);

    private const double CardWidthDips = 364.0;

    private readonly NotifyPayload _payload;
    private readonly string _spoolPath;
    private readonly bool _testWindow;
    private readonly AppWindow _appWindow;
    private readonly IntPtr _hwnd;
    private DesktopAcrylicController? _acrylicController;
    private SystemBackdropConfiguration? _backdropConfig;
    private DispatcherTimer? _expiry;
    private DispatcherTimer? _stackTimer;
    private Windows.Graphics.RectInt32 _workArea;
    private int _pixelWidth;
    private int _pixelHeight;
    private int _gapX;
    private int _gapBottom;
    private double _dpiScale = 1.0;
    private readonly uint _processId = (uint)Environment.ProcessId;
    private readonly long _processCreated;
    private bool _settled;
    private bool _usedPipe;
    private bool _expanded;
    private bool _pointerInside;
    private bool _flyoutOpen;
    private bool _composing;
    private bool _closed;
    private int _statusVersion;
    private int _compactLines;
    private Style? _accentStyle;
    private string _fullDetail = string.Empty;

    public MainWindow(string[] args)
    {
        InitializeComponent();
        if (!GetProcessTimes(GetCurrentProcess(), out long processCreated, out _, out _, out _))
        {
            processCreated = DateTime.UtcNow.Ticks;
        }
        _processCreated = processCreated;
        (_payload, _spoolPath) = ReadArguments(args);
        _testWindow = args.Contains("--test-window") && _payload.ToolName == "demo";
        TraceCard("created");

        // The entire borderless client area is interactive, including the caption buttons.
        Title = _payload.Title;
        BrandIcon.Source = new BitmapImage(new Uri(Path.Combine(AppContext.BaseDirectory, "Assets", "DSHIcon.png")));
        if (Application.Current.Resources.TryGetValue("AccentButtonStyle", out object? styleObj) && styleObj is Style accent)
        {
            _accentStyle = accent;
        }

        _hwnd = WinRT.Interop.WindowNative.GetWindowHandle(this);

        _appWindow = AppWindow.GetFromWindowId(Win32Interop.GetWindowIdFromWindow(_hwnd));
        _appWindow.IsShownInSwitchers = _testWindow;
        if (_appWindow.Presenter is OverlappedPresenter presenter)
        {
            presenter.IsAlwaysOnTop = true;
            presenter.IsResizable = false;
            presenter.IsMaximizable = false;
            presenter.IsMinimizable = false;
            presenter.SetBorderAndTitleBar(false, false);
        }

        ConfigureNativeAcrylicAndFrame(_hwnd);
        ApplyNoActivateStyle(true);

        ReplyBox.AddHandler(UIElement.PointerPressedEvent, new PointerEventHandler(OnReplyBoxPointerPressed), true);
        ReplyBox.TextCompositionStarted += (_, _) => _composing = true;
        ReplyBox.TextCompositionEnded += (_, _) => _composing = false;

        RenderPayload();
        LayoutBottomRight(_hwnd);
        RootGrid.Loaded += (_, _) =>
        {
            TraceCard("loaded");
            HeadingText.IsTextTrimmedChanged += (_, _) => UpdateExpandToggleVisibility();
            SessionText.IsTextTrimmedChanged += (_, _) => UpdateExpandToggleVisibility();
            MessageText.IsTextTrimmedChanged += (_, _) => UpdateExpandToggleVisibility();
            UpdateExpandToggleVisibility();
            FitHeightToContent();
            PlayEntranceAnimation();
        };
        Closed += OnWindowClosed;
    }

    public void ShowWithoutStealingFocus()
    {
        ApplyNoActivateStyle(true);
        _appWindow.Show(false);
        SetWindowPos(_hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
    }

    private void ApplyNoActivateStyle(bool noActivate)
    {
        long exStyle = GetWindowLongPtr(_hwnd, GWL_EXSTYLE).ToInt64();
        if (_testWindow) exStyle = (exStyle & ~(long)WS_EX_TOOLWINDOW) | 0x40000L; // WS_EX_APPWINDOW
        else exStyle |= WS_EX_TOOLWINDOW;
        if (noActivate) exStyle |= WS_EX_NOACTIVATE;
        else exStyle &= ~((long)WS_EX_NOACTIVATE);
        SetWindowLongPtr(_hwnd, GWL_EXSTYLE, new IntPtr(exStyle));
        SetWindowPos(_hwnd, IntPtr.Zero, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
    }

    private void ConfigureNativeAcrylicAndFrame(IntPtr hwnd)
    {
        int cornerPreference = 2; // DWMWCP_ROUND
        _ = DwmSetWindowAttribute(hwnd, 33, ref cornerPreference, sizeof(int));
        var margins = new MARGINS { cxLeftWidth = -1, cxRightWidth = -1, cyTopHeight = -1, cyBottomHeight = -1 };
        _ = DwmExtendFrameIntoClientArea(hwnd, ref margins);

        if (DesktopAcrylicController.IsSupported())
        {
            _backdropConfig = new SystemBackdropConfiguration
            {
                IsInputActive = true, // Keep translucent acrylic active even without focus
                Theme = MapTheme(RootGrid.ActualTheme),
            };
            _acrylicController = new DesktopAcrylicController
            {
                Kind = DesktopAcrylicKind.Thin,
            };
            ApplyAcrylicColors(RootGrid.ActualTheme);
            _acrylicController.AddSystemBackdropTarget(this.As<ICompositionSupportsSystemBackdrop>());
            _acrylicController.SetSystemBackdropConfiguration(_backdropConfig);
        }
        else
        {
            SystemBackdrop = new DesktopAcrylicBackdrop();
        }
    }

    private static SystemBackdropTheme MapTheme(ElementTheme theme)
    {
        return theme switch
        {
            ElementTheme.Dark => SystemBackdropTheme.Dark,
            ElementTheme.Light => SystemBackdropTheme.Light,
            _ => SystemBackdropTheme.Default,
        };
    }

    private void ApplyAcrylicColors(ElementTheme theme)
    {
        if (_acrylicController is null) return;
        bool isDark = theme == ElementTheme.Dark
            || (theme == ElementTheme.Default && Application.Current.RequestedTheme == ApplicationTheme.Dark);
        if (isDark)
        {
            _acrylicController.TintColor = Windows.UI.Color.FromArgb(255, 44, 44, 44);
            _acrylicController.TintOpacity = 0.24f;
            _acrylicController.LuminosityOpacity = 0.84f;
            _acrylicController.FallbackColor = Windows.UI.Color.FromArgb(255, 44, 44, 44);
        }
        else
        {
            _acrylicController.TintColor = Windows.UI.Color.FromArgb(255, 252, 252, 252);
            _acrylicController.TintOpacity = 0.14f;
            _acrylicController.LuminosityOpacity = 0.80f;
            _acrylicController.FallbackColor = Windows.UI.Color.FromArgb(255, 249, 249, 249);
        }
    }

    private void OnActualThemeChanged(FrameworkElement sender, object args)
    {
        if (_backdropConfig is not null)
        {
            _backdropConfig.Theme = MapTheme(sender.ActualTheme);
        }
        ApplyAcrylicColors(sender.ActualTheme);
    }

    private void PlayEntranceAnimation()
    {
        if (!new UISettings().AnimationsEnabled) return;
        SlideTransform.X = 18;
        RootGrid.Opacity = 0;
        var sb = new Storyboard();
        var slide = new DoubleAnimation
        {
            From = 18,
            To = 0,
            Duration = new Duration(TimeSpan.FromMilliseconds(180)),
            EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut },
        };
        Storyboard.SetTarget(slide, SlideTransform);
        Storyboard.SetTargetProperty(slide, "X");

        var fade = new DoubleAnimation
        {
            From = 0,
            To = 1,
            Duration = new Duration(TimeSpan.FromMilliseconds(150)),
        };
        Storyboard.SetTarget(fade, RootGrid);
        Storyboard.SetTargetProperty(fade, "Opacity");

        sb.Children.Add(slide);
        sb.Children.Add(fade);
        sb.Begin();
    }

    private void RenderPayload()
    {
        string kind = (_payload.Kind ?? "notice").Trim().ToLowerInvariant();
        ApplyStatusDot(kind);

        string sessionTitle = _payload.SessionTitle.Trim();
        string detail = _payload.Detail.Replace("\r\n", "\n").Trim();
        if (sessionTitle.Length == 0 && detail.Length == 0)
        {
            string rawBody = _payload.Body.Replace("\r\n", "\n").Trim();
            int nl = rawBody.IndexOf('\n');
            if (nl > 0)
            {
                sessionTitle = rawBody[..nl].Trim();
                detail = rawBody[(nl + 1)..].Trim();
            }
            else
            {
                detail = rawBody;
            }
        }

        bool isPureNotice = (kind == "completed" || kind == "test" || kind == "notice")
            && _payload.Actions.Count == 0
            && _payload.Input is null;
        _compactLines = Math.Clamp(_payload.CompactMaxLines, 1, 10);

        if (isPureNotice && sessionTitle.Length > 0)
        {
            HeadingText.Text = sessionTitle;
            SessionText.Visibility = Visibility.Collapsed;
            _fullDetail = detail.Length > 0 ? detail : _payload.Title;
            MessageText.Text = _fullDetail;
            MessageText.MaxLines = _compactLines;
            MessageText.Visibility = _fullDetail.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
        }
        else
        {
            HeadingText.Text = _payload.Title;
            string metaLine = sessionTitle;
            string toolName = (_payload.ToolName ?? string.Empty).Trim();
            if (toolName.Length > 0
                && !HeadingText.Text.Contains(toolName, StringComparison.OrdinalIgnoreCase)
                && !detail.StartsWith(toolName + "：", StringComparison.OrdinalIgnoreCase))
            {
                metaLine = metaLine.Length > 0 ? $"{metaLine} · {toolName}" : toolName;
            }

            if (metaLine.Length > 0)
            {
                SessionText.Text = metaLine;
                SessionText.Visibility = Visibility.Visible;
            }
            else
            {
                SessionText.Visibility = Visibility.Collapsed;
            }

            _fullDetail = detail;
            MessageText.Text = detail;
            MessageText.MaxLines = _compactLines;
            MessageText.Visibility = detail.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
        }

        RenderActions();
        RenderInput();
    }

    private void ApplyStatusDot(string kind)
    {
        Windows.UI.Color? dotColor = kind switch
        {
            "error" or "stopped" or "auto-review-failed" or "auto-review-denied" => Windows.UI.Color.FromArgb(255, 209, 52, 56),
            "reconnect" => Windows.UI.Color.FromArgb(255, 0, 120, 212),
            "approval" or "auto-review-approval" or "app-approval" or "plan-review" => Windows.UI.Color.FromArgb(255, 217, 119, 6),
            _ => null,
        };
        if (dotColor is Windows.UI.Color color)
        {
            StatusDot.Background = new SolidColorBrush(color);
            StatusDot.Visibility = Visibility.Visible;
        }
        else
        {
            StatusDot.Visibility = Visibility.Collapsed;
        }
    }

    private void RenderActions()
    {
        if (_payload.Actions.Count == 0)
        {
            OptionsScroll.Visibility = Visibility.Collapsed;
            ActionsGrid.Visibility = Visibility.Collapsed;
            return;
        }

        bool isOptionList = _payload.Actions.All(a => string.Equals(a.Style, "option", StringComparison.OrdinalIgnoreCase));
        if (isOptionList)
        {
            ActionsGrid.Visibility = Visibility.Collapsed;
            OptionsScroll.Visibility = Visibility.Visible;
            foreach (NotifyAction action in _payload.Actions)
            {
                var contentPanel = new StackPanel { Spacing = 2 };
                contentPanel.Children.Add(new TextBlock
                {
                    Text = action.Label,
                    FontFamily = new FontFamily("Segoe UI Variable Text"),
                    FontSize = 13,
                    FontWeight = Microsoft.UI.Text.FontWeights.Medium,
                    TextWrapping = TextWrapping.Wrap,
                });
                if (!string.IsNullOrWhiteSpace(action.Description))
                {
                    contentPanel.Children.Add(new TextBlock
                    {
                        Text = action.Description,
                        FontFamily = new FontFamily("Segoe UI Variable Text"),
                        FontSize = 12,
                        Opacity = 0.72,
                        TextWrapping = TextWrapping.Wrap,
                    });
                }
                var optionBtn = new Button
                {
                    Content = contentPanel,
                    Tag = action.Id,
                    HorizontalAlignment = HorizontalAlignment.Stretch,
                    HorizontalContentAlignment = HorizontalAlignment.Left,
                    MinHeight = 32,
                    Padding = new Thickness(10, 6, 10, 6),
                    CornerRadius = new CornerRadius(4),
                };
                string actionId = action.Id;
                AutomationProperties.SetName(optionBtn, action.Label);
                AutomationProperties.SetAutomationId(optionBtn, actionId);
                if (!string.IsNullOrWhiteSpace(action.Description)) AutomationProperties.SetHelpText(optionBtn, action.Description);
                optionBtn.Click += (_, _) => WriteResult(actionId);
                OptionsPanel.Children.Add(optionBtn);
            }
            return;
        }

        OptionsScroll.Visibility = Visibility.Collapsed;
        ActionsGrid.Visibility = Visibility.Visible;
        List<NotifyAction> ordered = _payload.Actions
            .Where(a => !IsPrimary(a.Style))
            .Concat(_payload.Actions.Where(a => IsPrimary(a.Style)))
            .ToList();

        ActionsGrid.ColumnDefinitions.Clear();
        ActionsGrid.Children.Clear();
        bool allowAccent = ordered.Count > 1;
        for (int i = 0; i < ordered.Count; i++)
        {
            ActionsGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            NotifyAction action = ordered[i];
            bool useAccent = allowAccent && IsPrimary(action.Style) && _accentStyle is not null;
            var button = new Button
            {
                Content = action.Label,
                Tag = action.Id,
                HorizontalAlignment = HorizontalAlignment.Stretch,
                MinHeight = 33,
                Padding = new Thickness(10, 5, 10, 5),
                FontFamily = new FontFamily("Segoe UI Variable Text"),
                FontSize = 14,
                FontWeight = useAccent ? Microsoft.UI.Text.FontWeights.SemiBold : Microsoft.UI.Text.FontWeights.Normal,
                CornerRadius = new CornerRadius(6),
            };
            if (useAccent)
            {
                button.Style = _accentStyle;
            }
            string actionId = action.Id;
            AutomationProperties.SetAutomationId(button, actionId);
            AutomationProperties.SetName(button, action.Label);
            button.Click += (_, _) => {
                TraceCard("click-" + actionId);
                WriteResult(actionId);
            };
            Grid.SetColumn(button, i);
            ActionsGrid.Children.Add(button);
        }
    }

    private void RenderInput()
    {
        if (_payload.Input is null)
        {
            InputPanel.Visibility = Visibility.Collapsed;
            return;
        }
        InputPanel.Visibility = Visibility.Visible;
        ReplyBox.PlaceholderText = _payload.Input.Placeholder;
        UpdateSendButtonState();
    }

    private void UpdateSendButtonState()
    {
        bool hasText = !string.IsNullOrWhiteSpace(ReplyBox.Text);
        SendButton.IsEnabled = hasText;
        if (hasText && _accentStyle is not null)
        {
            SendButton.Style = _accentStyle;
        }
        else
        {
            SendButton.Style = null;
        }
    }

    private void UpdateExpandToggleVisibility()
    {
        bool needed = _expanded || HeadingText.IsTextTrimmed || SessionText.IsTextTrimmed || MessageText.IsTextTrimmed;
        ExpandToggle.Visibility = !_settled && needed ? Visibility.Visible : Visibility.Collapsed;
    }

    private void OnExpandClicked(object sender, RoutedEventArgs args)
    {
        if (_settled) return;
        _expanded = !_expanded;
        HeadingText.MaxLines = _expanded ? 0 : 2;
        SessionText.MaxLines = _expanded ? 0 : 1;
        MessageText.MaxLines = _expanded ? 0 : _compactLines;
        ExpandGlyph.Glyph = _expanded ? "\uE70E" : "\uE70D";
        string label = _expanded ? "收起" : "展开全文";
        AutomationProperties.SetName(ExpandToggle, label);
        ToolTipService.SetToolTip(ExpandToggle, label);
        if (!_expanded) DetailScroll.ChangeView(null, 0, null, true);
        UpdateExpandToggleVisibility();
        FitHeightToContent();
    }

    private static bool IsAutoHideTaskbar()
    {
        var abd = new APPBARDATA { cbSize = Marshal.SizeOf<APPBARDATA>() };
        uint state = SHAppBarMessage(ABM_GETSTATE, ref abd);
        return (state & ABS_AUTOHIDE) != 0;
    }

    private void LayoutBottomRight(IntPtr hwnd)
    {
        uint dpi = GetDpiForWindow(hwnd);
        _dpiScale = dpi > 0 ? dpi / 96.0 : 1.0;
        _pixelWidth = (int)Math.Ceiling(CardWidthDips * _dpiScale);
        DisplayArea display = DisplayArea.GetFromWindowId(_appWindow.Id, DisplayAreaFallback.Primary);
        _workArea = display.WorkArea;
        _gapX = (int)Math.Round(12 * _dpiScale);
        _gapBottom = (int)Math.Round((IsAutoHideTaskbar() ? 40 : 12) * _dpiScale);
        // Keep decisions/reply outside both scrollers, even at high DPI or on a laptop.
        double available = Math.Max(140, (_workArea.Height - _gapBottom) / _dpiScale - 180);
        bool hasOptions = OptionsScroll.Visibility == Visibility.Visible;
        DetailScroll.MaxHeight = Math.Min(280, hasOptions ? available * 0.5 : available);
        OptionsScroll.MaxHeight = Math.Min(220, available * 0.5);
        FitHeightToContent();

        long timeout = Math.Clamp(_payload.TimeoutMs, 3000, 600000);
        _expiry = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(timeout) };
        _expiry.Tick += (_, _) =>
        {
            if (_pointerInside || _flyoutOpen || _composing || !string.IsNullOrWhiteSpace(ReplyBox.Text))
            {
                return;
            }
            _expiry?.Stop();
            WriteResult("expire");
        };
        _expiry.Start();

        // Cards are independent short-lived processes. Reconcile against the
        // actual pixel heights of older visible cards so taller cards (and
        // later expansion) can never overlap a neighbour.
        _stackTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(400) };
        // Never move a decision button under a pointer while the user is clicking.
        _stackTimer.Tick += (_, _) =>
        {
            if (!_pointerInside && !_flyoutOpen) PositionBottomRight(_pixelHeight);
        };
        _stackTimer.Start();
    }

    private static string ProcessImageName(uint processId)
    {
        IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
        if (handle == IntPtr.Zero) return string.Empty;
        try
        {
            var name = new StringBuilder(1024);
            int size = name.Capacity;
            if (!QueryFullProcessImageName(handle, 0, name, ref size) || size <= 0) return string.Empty;
            return name.ToString(0, size);
        }
        finally
        {
            CloseHandle(handle);
        }
    }

    private static bool IsCardWindow(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd) || !IsWindowVisible(hwnd)) return false;
        var className = new StringBuilder(128);
        if (GetClassName(hwnd, className, className.Capacity) <= 0
            || !string.Equals(className.ToString(), "WinUIDesktopWin32WindowClass", StringComparison.Ordinal))
        {
            return false;
        }
        GetWindowThreadProcessId(hwnd, out uint processId);
        return processId != 0
            && ProcessImageName(processId).EndsWith("\\DshNotifyCard.exe", StringComparison.OrdinalIgnoreCase);
    }

    private bool IsOlderCard(IntPtr hwnd)
    {
        if (hwnd == _hwnd || !IsCardWindow(hwnd)) return false;
        GetWindowThreadProcessId(hwnd, out uint processId);
        if (processId == _processId) return false;
        IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
        if (handle == IntPtr.Zero) return false;
        try
        {
            if (!GetProcessTimes(handle, out long created, out _, out _, out _)) return false;
            return created < _processCreated || (created == _processCreated && processId < _processId);
        }
        finally
        {
            CloseHandle(handle);
        }
    }

    private int OccupiedHeightPx()
    {
        int total = 0;
        int shellHeight = 0;
        int right = _workArea.X + _workArea.Width;
        int bottom = _workArea.Y + _workArea.Height - _gapBottom;
        int gap = Math.Max(1, (int)Math.Round(10 * _dpiScale));
        EnumWindows((hwnd, _) =>
        {
            if (hwnd == _hwnd || !IsWindowVisible(hwnd) || !GetWindowRect(hwnd, out RECT rect)) return true;
            int height = rect.bottom - rect.top;
            int width = rect.right - rect.left;
            if (rect.right <= right - _pixelWidth - _gapX || rect.left >= right || rect.top >= bottom ||
                rect.bottom <= _workArea.Y || height < 1 || width < 1) return true;
            if (IsOlderCard(hwnd))
            {
                total += height + gap;
                return true;
            }
            // Reserve the area of an actual Windows toast. Ignore fullscreen
            // shell surfaces, the taskbar, cloaked toasts and the notification center.
            if (width < 240 * _dpiScale || width > 530 * _dpiScale || height < 55 * _dpiScale ||
                height > 480 * _dpiScale || rect.right < right - 85 * _dpiScale ||
                rect.top < bottom - 620 * _dpiScale || rect.bottom > bottom + 60 * _dpiScale) return true;
            if ((GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64() & 8L) == 0) return true;
            if (DwmGetWindowAttribute(hwnd, 14, out int cloaked, sizeof(int)) == 0 && cloaked != 0) return true;
            GetWindowThreadProcessId(hwnd, out uint pid);
            if (string.Equals(Path.GetFileName(ProcessImageName(pid)), "ShellExperienceHost.exe", StringComparison.OrdinalIgnoreCase))
                shellHeight = Math.Max(shellHeight, bottom - rect.top + gap);
            return true;
        }, IntPtr.Zero);
        return total + shellHeight;
    }

    private void PositionBottomRight(int pixelHeight)
    {
        int maxTop = _workArea.Y + _workArea.Height - pixelHeight - _gapBottom - OccupiedHeightPx();
        int minTop = _workArea.Y + (int)Math.Round(12 * _dpiScale);
        int top = Math.Max(minTop, maxTop);
        int left = _workArea.X + _workArea.Width - _pixelWidth - _gapX;
        PointInt32 current = _appWindow.Position;
        if (current.X != left || current.Y != top) _appWindow.Move(new PointInt32(left, top));
    }

    private void FitHeightToContent()
    {
        RootGrid.UpdateLayout();
        RootGrid.Measure(new Windows.Foundation.Size(CardWidthDips, double.PositiveInfinity));
        double heightInDips = Math.Max(88, RootGrid.DesiredSize.Height);
        _pixelHeight = (int)Math.Ceiling(heightInDips * _dpiScale);
        _appWindow.Resize(new SizeInt32(_pixelWidth, _pixelHeight));
        PositionBottomRight(_pixelHeight);
    }

    private static bool IsPrimary(string? style)
    {
        return string.Equals(style, "success", StringComparison.OrdinalIgnoreCase)
            || string.Equals(style, "accent", StringComparison.OrdinalIgnoreCase)
            || string.Equals(style, "primary", StringComparison.OrdinalIgnoreCase);
    }

    private void OnSurfacePointerEntered(object sender, PointerRoutedEventArgs args)
    {
        _pointerInside = true;
    }

    private void OnSurfacePointerExited(object sender, PointerRoutedEventArgs args)
    {
        _pointerInside = false;
    }

    private void OnRootKeyDown(object sender, KeyRoutedEventArgs args)
    {
        if (_flyoutOpen || _composing) return;
        if (args.Key == VirtualKey.Escape)
        {
            args.Handled = true;
            Dismiss();
        }
    }

    private void Dismiss()
    {
        if (_settled) Close();
        else WriteResult("dismiss");
    }

    private void OnCloseClicked(object sender, RoutedEventArgs args)
    {
        Dismiss();
    }

    private void OnMoreClicked(object sender, RoutedEventArgs args)
    {
        if (_settled) return;
        var flyout = new MenuFlyout();
        if (!_payload.MenuActions.Any(item => item.Id == "open"))
        {
            var open = new MenuFlyoutItem { Text = "在 DSH 中打开" };
            open.Click += (_, _) => WriteResult("open");
            flyout.Items.Add(open);
        }
        var copy = new MenuFlyoutItem { Text = "复制通知内容", Icon = new SymbolIcon(Symbol.Copy) };
        copy.Click += (_, _) => CopyNotification();
        flyout.Items.Add(copy);
        string lastGroup = string.Empty;
        foreach (NotifyMenuAction item in _payload.MenuActions)
        {
            string group = item.Group ?? string.Empty;
            if (lastGroup != group)
            {
                flyout.Items.Add(new MenuFlyoutSeparator());
            }
            lastGroup = group;
            var menuItem = new MenuFlyoutItem { Text = item.Label };
            string actionId = item.Id;
            menuItem.Click += (_, _) => WriteResult(actionId);
            flyout.Items.Add(menuItem);
        }
        _flyoutOpen = true;
        ApplyNoActivateStyle(false);
        SetForegroundWindow(_hwnd);
        flyout.Closed += (_, _) =>
        {
            _flyoutOpen = false;
            if (!_settled)
            {
                ApplyNoActivateStyle(true);
            }
        };
        flyout.ShowAt(MoreButton);
    }

    private async void CopyNotification()
    {
        if (_settled) return;
        try
        {
            var data = new DataPackage();
            data.SetText(string.Join(Environment.NewLine, new[] { HeadingText.Text, SessionText.Text, _fullDetail }
                .Where(line => !string.IsNullOrWhiteSpace(line))));
            Clipboard.SetContent(data);
            Clipboard.Flush();
            ShowStatus("已复制通知内容", "\uE73E");
        }
        catch (Exception)
        {
            ShowStatus("剪贴板不可用，请重试", "\uE7BA");
        }
        int version = _statusVersion;
        await Task.Delay(1400);
        if (_closed || _settled || version != _statusVersion) return;
        StatusPanel.Visibility = Visibility.Collapsed;
        FitHeightToContent();
    }

    private void OnSurfaceTapped(object sender, TappedRoutedEventArgs args)
    {
        if (_settled) return;
        DependencyObject? node = args.OriginalSource as DependencyObject;
        while (node is not null && node != RootGrid)
        {
            if (node is Microsoft.UI.Xaml.Controls.Primitives.ButtonBase || node is TextBox) return;
            node = VisualTreeHelper.GetParent(node);
        }
        WriteResult("open");
    }

    private void OnReplyBoxPointerPressed(object sender, PointerRoutedEventArgs args)
    {
        // Promote window to interactive foreground only when the user explicitly clicks the input box.
        ApplyNoActivateStyle(false);
        SetForegroundWindow(_hwnd);
        ReplyBox.Focus(FocusState.Pointer);
    }

    private void OnReplyTextChanged(object sender, TextChangedEventArgs args)
    {
        UpdateSendButtonState();
    }

    private void OnSendClicked(object sender, RoutedEventArgs args)
    {
        SubmitReply();
    }

    private void OnReplyKeyDown(object sender, KeyRoutedEventArgs args)
    {
        // The IME owns Enter and Escape while the user is selecting a candidate.
        if (_composing) return;
        if (args.Key == VirtualKey.Escape)
        {
            args.Handled = true;
            WriteResult("dismiss");
            return;
        }
        if (args.Key != VirtualKey.Enter) return;
        args.Handled = true;
        SubmitReply();
    }

    private void SubmitReply()
    {
        string value = ReplyBox.Text ?? string.Empty;
        if (string.IsNullOrWhiteSpace(value) || value.Contains('\0'))
        {
            ApplyNoActivateStyle(false);
            SetForegroundWindow(_hwnd);
            ReplyBox.Focus(FocusState.Programmatic);
            return;
        }
        WriteResult("submit", value);
    }

    private void OnWindowClosed(object sender, WindowEventArgs args)
    {
        TraceCard(_settled ? "closed-after-decision" : "closed-externally");
        _closed = true;
        _stackTimer?.Stop();
        _stackTimer = null;
        _acrylicController?.Dispose();
        _acrylicController = null;
        _backdropConfig = null;
        if (_settled) return;
        _settled = true;
        _expiry?.Stop();
        AppendResult("dismiss", null);
    }

    private void ShowStatus(string message, string glyph)
    {
        ++_statusVersion;
        StatusIcon.Glyph = glyph;
        StatusText.Text = message;
        StatusPanel.Visibility = Visibility.Visible;
        FitHeightToContent();
    }

    private async void WriteResult(string action, string? value = null)
    {
        if (_settled) return;
        _settled = true;
        _expiry?.Stop();
        bool sent = AppendResult(action, value);
        TraceCard("result-" + action + (!sent ? "-failed" : _usedPipe ? "-pipe" : "-file"));
        if (sent && (action == "open" || action == "open-settings"))
        {
            Close();
            return;
        }
        if (sent && (action == "dismiss" || action == "expire"))
        {
            if (new UISettings().AnimationsEnabled)
            {
                var sb = new Storyboard();
                var fade = new DoubleAnimation
                {
                    From = RootGrid.Opacity,
                    To = 0,
                    Duration = new Duration(TimeSpan.FromMilliseconds(110)),
                };
                Storyboard.SetTarget(fade, RootGrid);
                Storyboard.SetTargetProperty(fade, "Opacity");
                sb.Children.Add(fade);
                sb.Begin();
                await Task.Delay(115);
            }
            if (!_closed) Close();
            return;
        }

        InputPanel.Visibility = Visibility.Collapsed;
        ActionsGrid.Visibility = Visibility.Collapsed;
        OptionsScroll.Visibility = Visibility.Collapsed;
        ExpandToggle.Visibility = Visibility.Collapsed;
        MoreButton.Visibility = Visibility.Collapsed;
        int delay = 1100;
        if (!sent)
        {
            ShowStatus("无法确认提交，请回到 DSH 核对", "\uE7BA");
            delay = 3200;
        }
        else if (_payload.Ack && action is "allow" or "reject")
        {
            ShowStatus("等待 DSH 确认…", "\uE823");
            var result = ApprovalReceipt.Outcome.Unconfirmed;
            try
            {
                result = _usedPipe
                    ? await ApprovalReceipt.ReadPipeAsync(Console.OpenStandardInput(), _payload.Nonce, action)
                    : await ApprovalReceipt.WaitAsync(_spoolPath, _payload.Nonce, action);
            }
            catch (Exception error)
            {
                WriteFailure(error);
            }
            if (_closed) return;
            TraceCard("ack-" + result);
            switch (result)
            {
                case ApprovalReceipt.Outcome.Accepted:
                    ShowStatus(action == "allow" ? "已允许本次操作" : "已拒绝本次操作", "\uE73E");
                    break;
                case ApprovalReceipt.Outcome.Stale:
                    ShowStatus("这条审批已失效，请查看当前对话", "\uE946");
                    delay = 2600;
                    break;
                default:
                    ShowStatus("未收到确认，请回到 DSH 核对", "\uE7BA");
                    delay = 3200;
                    break;
            }
        }
        else
        {
            string message = action switch
            {
                "submit" => "已提交回复",
                "allow" or "reject" or "approve" => "审批已提交，等待 DSH 处理",
                "retry" or "retry-error" or "reconnect" => "已提交重试请求",
                "mute-session" => "已提交静音请求",
                _ => "已提交，等待 DSH 处理",
            };
            ShowStatus(message, "\uE946");
        }
        await Task.Delay(delay);
        if (!_closed) Close();
    }

    private bool AppendResult(string action, string? value)
    {
        byte[] bytes = ApprovalReceipt.EncodeAction(_payload.Id, _payload.Tag, _payload.Nonce, action, value);
        if (_payload.ResultChannel == "stdio")
        {
            try
            {
                _usedPipe = ApprovalReceipt.WriteToPipe(Console.OpenStandardOutput(), bytes);
                if (_usedPipe) return true;
                ReportError(nameof(InvalidOperationException));
            }
            catch (Exception error)
            {
                // Older hosts and broken pipes can still use the correlated file.
                ReportError(error.GetType().Name);
            }
        }
        Exception? lastError = null;
        for (int attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                using var stream = new FileStream(
                    _spoolPath,
                    FileMode.Append,
                    FileAccess.Write,
                    FileShare.ReadWrite | FileShare.Delete,
                    4096,
                    FileOptions.WriteThrough);
                stream.Write(bytes, 0, bytes.Length);
                stream.Flush(flushToDisk: true);
                return true;
            }
            catch (Exception error)
            {
                lastError = error;
                if (attempt < 2) Thread.Sleep(25);
            }
        }
        if (lastError is not null)
        {
            WriteFailure(lastError);
        }
        return false;
    }

    private void TraceCard(string stage)
    {
        if (!_testWindow) return;
        try
        {
            ApprovalReceipt.WriteToPipe(Console.OpenStandardError(), Encoding.UTF8.GetBytes("CARD_STAGE " + stage + "\n"));
        }
        catch { /* Diagnostics must never block a decision. */ }
    }

    private static bool ReportError(string type)
    {
        try
        {
            return ApprovalReceipt.WriteToPipe(Console.OpenStandardError(), Encoding.UTF8.GetBytes("DSH_NOTIFY_ERROR:" + type + "\n"));
        }
        catch { return false; }
    }

    internal static void WriteFailure(Exception error)
    {
        // Exceptions from JSON/XAML/IO can include the message text or private paths.
        // Never record their message, stack or command line in the diagnostics.
        string type = error.GetType().Name;
        if (ReportError(type)) return;
        try
        {
            string directory = Path.GetDirectoryName(Path.GetTempPath()) ?? Path.GetTempPath();
            string[] args = App.StartupArguments;
            for (int index = 0; index + 1 < args.Length; index++)
            {
                if (string.Equals(args[index], "--spool-path", StringComparison.OrdinalIgnoreCase))
                {
                    directory = Path.GetDirectoryName(args[index + 1]) ?? directory;
                    break;
                }
            }
            File.AppendAllText(Path.Combine(directory, "winui-error.log"), DateTime.UtcNow.ToString("o") + " " + type + "\n", new UTF8Encoding(false));
        }
        catch { /* diagnostic only */ }
    }

    private static (NotifyPayload Payload, string SpoolPath) ReadArguments(string[] args)
    {
        string? encoded = null;
        string? spool = null;
        for (int index = 0; index < args.Length; index++)
        {
            if (string.Equals(args[index], "--payload-base64", StringComparison.OrdinalIgnoreCase) && index + 1 < args.Length) encoded = args[++index];
            else if (string.Equals(args[index], "--spool-path", StringComparison.OrdinalIgnoreCase) && index + 1 < args.Length) spool = args[++index];
        }
        if (string.IsNullOrWhiteSpace(encoded) || string.IsNullOrWhiteSpace(spool)) throw new ArgumentException("WinUI notification requires --payload-base64 and --spool-path");
        byte[] bytes = Convert.FromBase64String(encoded);
        NotifyPayload payload = JsonSerializer.Deserialize<NotifyPayload>(Encoding.UTF8.GetString(bytes), new JsonSerializerOptions { PropertyNameCaseInsensitive = true })
            ?? throw new ArgumentException("WinUI notification payload is empty");
        if (string.IsNullOrEmpty(payload.Id) || string.IsNullOrEmpty(payload.Nonce) || string.IsNullOrEmpty(payload.Tag)) throw new ArgumentException("WinUI notification payload lacks correlation fields");
        payload.Actions ??= new List<NotifyAction>();
        payload.Actions.RemoveAll(action => action is null || string.IsNullOrEmpty(action.Id) || string.IsNullOrEmpty(action.Label));
        payload.MenuActions ??= new List<NotifyMenuAction>();
        payload.MenuActions.RemoveAll(action => action is null || string.IsNullOrEmpty(action.Id) || string.IsNullOrEmpty(action.Label));
        payload.Title ??= string.Empty;
        payload.Body ??= string.Empty;
        payload.SessionTitle ??= string.Empty;
        payload.Detail ??= string.Empty;
        if (payload.Title.Length == 0 && payload.Body.Length == 0) throw new ArgumentException("WinUI notification needs a title or body");
        return (payload, spool);
    }
}

internal sealed class NotifyPayload
{
    [JsonPropertyName("id")] public string Id { get; set; } = string.Empty;
    [JsonPropertyName("tag")] public string Tag { get; set; } = string.Empty;
    [JsonPropertyName("nonce")] public string Nonce { get; set; } = string.Empty;
    [JsonPropertyName("title")] public string Title { get; set; } = string.Empty;
    [JsonPropertyName("body")] public string Body { get; set; } = string.Empty;
    [JsonPropertyName("sessionTitle")] public string SessionTitle { get; set; } = string.Empty;
    [JsonPropertyName("detail")] public string Detail { get; set; } = string.Empty;
    [JsonPropertyName("toolName")] public string ToolName { get; set; } = string.Empty;
    [JsonPropertyName("kind")] public string Kind { get; set; } = "notice";
    [JsonPropertyName("compactMaxLines")] public int CompactMaxLines { get; set; } = 3;
    [JsonPropertyName("slotIndex")] public int SlotIndex { get; set; }
    [JsonPropertyName("actions")] public List<NotifyAction> Actions { get; set; } = new();
    [JsonPropertyName("menuActions")] public List<NotifyMenuAction> MenuActions { get; set; } = new();
    [JsonPropertyName("input")] public NotifyInput? Input { get; set; }
    [JsonPropertyName("timeoutMs")] public int TimeoutMs { get; set; } = 60000;
    [JsonPropertyName("ack")] public bool Ack { get; set; }
    [JsonPropertyName("resultChannel")] public string? ResultChannel { get; set; }
}

internal sealed class NotifyAction
{
    [JsonPropertyName("id")] public string Id { get; set; } = string.Empty;
    [JsonPropertyName("label")] public string Label { get; set; } = string.Empty;
    [JsonPropertyName("description")] public string? Description { get; set; }
    [JsonPropertyName("style")] public string? Style { get; set; }
}

internal sealed class NotifyMenuAction
{
    [JsonPropertyName("id")] public string Id { get; set; } = string.Empty;
    [JsonPropertyName("label")] public string Label { get; set; } = string.Empty;
    [JsonPropertyName("group")] public string? Group { get; set; }
}

internal sealed class NotifyInput
{
    [JsonPropertyName("placeholder")] public string Placeholder { get; set; } = string.Empty;
    [JsonPropertyName("button")] public string Button { get; set; } = "发送";
}
