[简体中文](README.md) · **English**

![DSH Notify · Windows 11   /   DeepSeek Harness](assets/banner.svg)

# DSH Notify

Keep working in another app while DeepSeek Harness asks a question, requests approval or finishes a task. Click a card to return to the originating session.

![DSH Notify · Interface tour](assets/tour.gif)

> Four WinUI test cards use a fictional task. No reply, approval or permission change was submitted.

**Full-size screenshots**  [Answer a question](assets/view-1.png) · [Review a request](assets/view-2.png) · [Resume a session](assets/view-3.png) · [Follow up](assets/view-4.png)

## Features

| Tool | What you can do |
|---|---|
| **Focus** | Suppress popups while DSH is focused and clear idle cards on return. Mute sessions or control subtask notifications. |
| **Native cards** | WinUI 3 cards stack without taking typing focus. Hover to pause the timer and expand longer text. |
| **Inline answers** | Pick an option or type a custom answer. Configure reply fields independently for completions, errors and questions. |
| **Session routing** | Open the source conversation from the card body or choose to reconnect after an interruption. |
| **Approval scope** | Review allow and decline choices. Keep one-time actions distinct from session and global rules to avoid unintended lasting access. |
| **Preferences** | Preview timeout, line limits and reply fields in settings. Check notification content before recording. |

## First run

With the plugin loaded, open Desktop Notifications in DSH settings. Preview a card, choose the line limit, reply field and timeout, then switch away from DSH to see the alert. Return to check foreground suppression. Enable only one copy.

## Scope

This independent local plugin uses the package name `@local/dsh-desktop-notify-st`. WinUI cards target Windows x64 with a .NET 9 runtime. Turning off popups leaves configured automatic approvals in place. Review those rules separately. Check the DSH session for the actual outcome.


### Inside the app

<p align="center">
<a href="assets/view-1.png"><img src="assets/view-1.png" width="48%" alt="Answer a question"></a>
<a href="assets/view-2.png"><img src="assets/view-2.png" width="48%" alt="Review a request"></a>
</p>

---

This preview contains documentation only. The walkthrough assumes an existing development build. No download is available here.

[Security and privacy](SECURITY.md)
