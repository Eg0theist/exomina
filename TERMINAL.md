# Terminal

Open **Terminal** in Advanced view, or show the Terminal panel in Workspaces.

## Interactive sessions

Choose **New interactive session** to start in your home folder. Choose **Open in workspace** to start in the chat's current project or workspace folder. The execution host starts Windows PowerShell through ConPTY on Windows and an interactive `/bin/sh` through a PTY on macOS and Linux. The panel labels the starting folder. The shell maintains its own current folder as you work.

The current folder, variables and interactive programs persist within a session. You can type, resize the terminal, send **Ctrl+C** or choose **Close session** to end its process tree. Closing or floating the panel keeps the session running. Enable **Keep running after Exomina closes** to reconnect to a live session after reopening the app. Input permissions are checked again. Windows updates can keep sessions open when the execution host supports the handoff. If a shell has ended, you can read its recent output and use **Reopen here** to start a fresh shell in the last folder Exomina recorded.

Interactive sessions follow the chat's permission level. Ask and Auto-edit
request a whole-session shell grant; a command-prefix allowance cannot replace
that grant. Full access opens sessions without an extra prompt. Read only mode
and command deny rules block interactive shells because raw terminal input
cannot be checked as individual commands. A terminal runs with your OS user's file and process permissions. The starting folder provides no OS sandbox. The host passes a limited set of environment variables. Windows PowerShell starts without loading user profiles.

Sessions belong to one saved desktop chat and its canonical workspace. Private chats cannot open interactive sessions. Client-isolated tasks have no agent shell tools. Input is serialized and bounded. Policy, privacy and workspace changes revoke access.
Output has a bounded in-memory ring buffer; truncation is reported explicitly.
Terminal control sequences cannot silently write the clipboard or open links.

## Agent commands

For interactive work, agents can use `terminal_open`, `terminal_read`,
`terminal_input`, `terminal_resize` and `terminal_close`. The resulting
**Shared with AI** session starts in the task workspace and appears in Agent commands. You can view and type
into that same session, interrupt it or close it. AI tools cannot access a
user-owned terminal by guessing its handle. Shell output is untrusted source
data, and only output explicitly read by the AI enters its tool context.

Native provider terminals are separate. When the connected Codex runtime
supports its native background-terminal API, this panel can list the current
thread's terminals and stop an individual one through the provider protocol.
Existing private provider commands do not expose an attachable stdin channel.
Their command receipts remain available below; unsupported providers report
their capability explicitly. Stop agent task still stops the full chat task.

## Direct commands

The original bounded command console remains available. Each command starts a
fresh process in the chat's workspace using PowerShell on Windows or `/bin/sh` on macOS and Linux. It follows the chat's permission level, deny rules and approval controls, and has its own **Stop** control. In the **Direct commands** tab, choose 30 seconds, 60 seconds or 2 minutes for the time limit. Directory changes and variables do not carry into the next command.

Up to 20 recent direct command transcripts share an in-memory history limit,
with up to 262,144 visible characters each. A zero exit code reports process
completion and does not independently verify the command's intended effects.
