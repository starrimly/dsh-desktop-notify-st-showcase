[简体中文](README.md) · **English**

![DSH Notify · DeepSeek Harness   /   Windows 11   /   WinUI 3](assets/banner.svg)

# DSH Notify

I often give DeepSeek Harness a task and go back to my editor. Sometimes I check in much later, only to find it has been waiting for me to answer a question.

DSH Notify adds **Windows 11 desktop notifications** for completions, errors, questions and tool approvals. A card appears in the lower-right corner. I can answer a short question there or click the body to open the exact conversation that needs attention.

![DSH Notify · Interface tour](assets/tour.gif)

*These WinUI 3 test cards use a fictional task. The capture uses a solid background. On the desktop, the acrylic effect varies with what is behind the window.*

## What you can do on a card

**Answer a question.** Choose one of the suggested options or type a different answer. Completion and error cards can also include a reply field for follow-up instructions.

**Review a request.** Read the tool and operation, then allow it once or decline. The menu distinguishes session-only permission from an ongoing rule. For a one-off task, you can leave long-term settings untouched. Check the DSH conversation for the actual result.

**Recover a connection.** When a task can resume, choose **Reconnect and continue**. You can also open the conversation first to check where it stopped.

<p align="center">
<a href="assets/view-1.png"><img src="assets/view-1.png" width="48%" alt="Options and inline reply"></a>
<a href="assets/view-2.png"><img src="assets/view-2.png" width="48%" alt="Approval request"></a>
</p>

[Reconnect](assets/view-3.png) · [Follow up on a completed task](assets/view-4.png)

## How it fits into Windows

I wanted the cards to feel like system notifications without taking keyboard focus from the editor. Each WinUI 3 card is 364 DIP wide, with Windows 11 thin acrylic, rounded corners and a shadow. Cards stack upward from the lower-right corner. Hover to pause the timer or expand a longer message.

By default, notifications stay quiet while DSH is in front. Returning to DSH clears idle cards. In **Settings → Desktop Notifications**, preview a card, adjust its timeout and line limit, choose which events include reply fields or mute an individual conversation.

**Turning off notifications leaves automatic approval rules in place.** Review approval settings separately to revoke those permissions.

This independent plugin uses the package name `@local/dsh-desktop-notify-st`. The native cards target Windows x64 with .NET 9 and the Windows App SDK.

---

This repository showcases the app. Source code and installers are not included. [Security and privacy](SECURITY.md)
