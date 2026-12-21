using Microsoft.UI.Xaml;

namespace DshNotifyCard;

public partial class App : Application
{
    private MainWindow? _window;
    public static string[] StartupArguments { get; private set; } = Array.Empty<string>();

    public App()
    {
        InitializeComponent();
        UnhandledException += (_, e) => MainWindow.WriteFailure(e.Exception);
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        StartupArguments = Environment.GetCommandLineArgs().Skip(1).ToArray();
        try
        {
            _window = new MainWindow(StartupArguments);
            _window.ShowWithoutStealingFocus();
        }
        catch (Exception error)
        {
            MainWindow.WriteFailure(error);
            Environment.ExitCode = 1;
            Exit();
        }
    }
}
