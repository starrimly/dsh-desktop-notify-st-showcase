<h1 align="center">DSH Notify // DeepSeek Harness</h1>
<p align="center"><em>Reply, review tool requests and return to the right DSH session from a native Windows card.</em></p>
<p align="center">
<img alt="platform Windows 11" src="https://img.shields.io/badge/platform-Windows%2011-40566b?style=flat-square">
<img alt="stack WinUI 3" src="https://img.shields.io/badge/stack-WinUI%203-52665e?style=flat-square">
<img alt="license GPLv3" src="https://img.shields.io/badge/license-GPLv3-665c50?style=flat-square">
</p>
<p align="center"><a href="README.md">简体中文</a> &nbsp; / &nbsp; English</p>
<p align="center"><a href="#features">Features</a> &nbsp; · &nbsp; <a href="#demo">Demo</a> &nbsp; · &nbsp; <a href="#build">Build</a> &nbsp; · &nbsp; <a href="#license">License</a></p>

<p align="center">
<a href="assets/view-1.png"><img src="assets/view-1.png" width="46%" alt="DSH Notify 1"></a>
<a href="assets/view-2.png"><img src="assets/view-2.png" width="46%" alt="DSH Notify 2"></a>
</p>

<a id="features"></a>

I often give DeepSeek Harness a task and go back to my editor. Sometimes I check in much later, only to find it has been waiting for me to answer a question.

DSH Notify adds **Windows 11 desktop notifications** for completions, errors, questions and tool approvals. A card appears in the lower-right corner. I can answer a short question there or click the body to open the exact conversation that needs attention.

## What you can do on a card

**Answer a question.** Choose one of the suggested options or type a different answer. Completion and error cards can also include a reply field for follow-up instructions.

**Review a request.** Read the tool and operation, then allow it once or decline. The menu distinguishes session-only permission from an ongoing rule. For a one-off task, you can leave long-term settings untouched. Check the DSH conversation for the actual result.

**Recover a connection.** When a task can resume, choose **Reconnect and continue**. You can also open the conversation first to check where it stopped.

[Reconnect](assets/view-3.png) · [Follow up on a completed task](assets/view-4.png)

## How it fits into Windows

I wanted the cards to feel like system notifications without taking keyboard focus from the editor. Each WinUI 3 card is 364 DIP wide, with Windows 11 thin acrylic, rounded corners and a shadow. Cards stack upward from the lower-right corner. Hover to pause the timer or expand a longer message.

By default, notifications stay quiet while DSH is in front. Returning to DSH clears idle cards. In **Settings → Desktop Notifications**, preview a card, adjust its timeout and line limit, choose which events include reply fields or mute an individual conversation.

**Turning off notifications leaves automatic approval rules in place.** Review approval settings separately to revoke those permissions.

This independent plugin uses the package name `@local/dsh-desktop-notify-st`. The native cards target Windows x64 with .NET 9 and the Windows App SDK.

<a id="demo"></a>

<details>
<summary>Demo · GIF</summary>

![DSH Notify · Demo](assets/tour.gif)

*These WinUI 3 test cards use a fictional task. The capture uses a solid background. On the desktop, the acrylic effect varies with what is behind the window.*

</details>

<a id="build"></a>

## Build

[lib](lib) · [winui/DshNotifyCard](winui/DshNotifyCard) · [test](test)

Install Node.js 22.17, the x64 .NET 9 SDK and .NET Framework 4.x. Build the focus helper and WinUI cards before running tests. The first build uses NuGet. Load the built directory as a local plugin in DSH, enable one copy and restart. Open Desktop notifications in Settings.

~~~powershell
.\tools\build.ps1
node --test test/*.test.mjs
~~~

<a id="license"></a>

## License

Project source is licensed under [GNU GPL v3.0](LICENSE) (GPL-3.0-only). Provide corresponding source when distributing modified builds, as required by the license. Third-party components retain their own licenses.

[Security](SECURITY.md)
