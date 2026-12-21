<h1 align="center">DSH Notify // DeepSeek Harness</h1>
<p align="center"><em>在桌面通知里回答问题、确认工具调用，点开卡片回到原会话。</em></p>
<p align="center">
<img alt="platform Windows 11" src="https://img.shields.io/badge/platform-Windows%2011-40566b?style=flat-square">
<img alt="stack WinUI 3" src="https://img.shields.io/badge/stack-WinUI%203-52665e?style=flat-square">
<img alt="license GPLv3" src="https://img.shields.io/badge/license-GPLv3-665c50?style=flat-square">
</p>
<p align="center">简体中文 &nbsp; / &nbsp; <a href="README.en.md">English</a></p>
<p align="center"><a href="#features">功能</a> &nbsp; · &nbsp; <a href="#demo">演示</a> &nbsp; · &nbsp; <a href="#build">构建与测试</a> &nbsp; · &nbsp; <a href="#license">许可</a></p>

<p align="center">
<a href="assets/view-1.png"><img src="assets/view-1.png" width="46%" alt="DSH Notify 1"></a>
<a href="assets/view-2.png"><img src="assets/view-2.png" width="46%" alt="DSH Notify 2"></a>
</p>

<a id="features"></a>

我经常把任务交给 DeepSeek Harness，切回编辑器继续写代码。过一会儿才发现，它早就停在一个等我回答的问题上了。

这个插件给 DSH 补了一套 **Windows 11 桌面提醒**。任务完成、报错、需要我选一个方案，或者有工具等我确认时，右下角会出现一张卡片。简单的问题可以当场回答，要看上下文就点正文，直接回到那条会话。

## 卡片上能做什么

**提问。** 单选题会直接列出选项。如果两个方案都不合适，可以在输入框里补一句自己的要求。任务完成或出错后，也可以按设置显示输入框，接着告诉 DSH 下一步做什么。

**审批。** 看清工具和操作说明后，可以允许这一次或拒绝。卡片菜单还区分「本会话自动允许」和「始终自动允许」。临时任务只想放行一次，就不用改长期规则。最终结果以 DSH 会话里的记录为准。

**断线。** 如果当前任务支持恢复，卡片上会有「重连并继续」。也可以先打开原对话，确认上次停在哪里。

[断线重连](assets/view-3.png) · [完成后继续回复](assets/view-4.png)

## 为什么单独做了 Windows 界面

我希望它看起来像系统通知，写代码时又不会突然抢走键盘焦点。卡片用 WinUI 3 绘制，宽 364 DIP，采用 Windows 11 的薄亚克力背景、圆角和阴影。几条消息会沿屏幕右下角向上排列。鼠标移到卡片上，倒计时就暂停，长消息可以展开慢慢看。

DSH 在前台时默认不重复弹出提醒。切回 DSH 后，闲置的卡片会收起。设置集中在「设置 → 桌面提醒」，可以预览效果，改停留时间和折叠行数，分别控制哪些消息带输入框，也可以只静音一个会话。

**关闭提醒不会撤销自动允许规则。** 要取消之前的授权，请单独检查审批设置。

这是个人开发的桌面插件，包名为 `@local/dsh-desktop-notify-st`。原生卡片面向 Windows x64，使用 .NET 9 和 Windows App SDK。

<a id="demo"></a>

<details>
<summary>演示 · GIF</summary>

![DSH Notify · 演示](assets/tour.gif)

*四张卡片来自 WinUI 3 测试窗口，使用虚构任务。截图使用纯色背景，实际窗口的亚克力效果会随桌面背景变化。*

</details>

<a id="build"></a>

## 构建与测试

[lib](lib) · [winui/DshNotifyCard](winui/DshNotifyCard) · [test](test)

准备 Node.js 22.17、.NET 9 x64 SDK 和 .NET Framework 4.x。先构建窗口定位工具和 WinUI 卡片，再运行测试。首次构建需要 NuGet。将构建后的目录作为本地插件载入 DSH，只启用一份，重启后打开「设置 → 桌面提醒」。

~~~powershell
.\tools\build.ps1
node --test test/*.test.mjs
~~~

<a id="license"></a>

## 许可

项目源码按 [GNU GPL v3.0](LICENSE)（GPL-3.0-only）发布。分发修改版时，请按许可提供对应源码。第三方组件保留各自的许可。

[安全与隐私](SECURITY.md)
