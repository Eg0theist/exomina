# Exomina 0.8

**Put your AI models to work together. Build the tools you wish you had.**

Exomina is a free, open-source desktop workspace where several AI models can work on the same project. Ask them to investigate a question independently, divide up the work, or pick up where another model left off. With your permission, they can research in a browser you can see, edit your files and run tests in a terminal you share.

Your conversations live on your computer. When the project outgrows the tools you started with, describe what’s missing. You can build a standalone app or add a new tool to Exomina itself.

**[Download the public beta](https://github.com/Eg0theist/exomina/releases)** · [Website](https://exomina.egotheist.org/) · [Quick start](START-HERE.txt) · [Installation](BETA.md) · [Platform support](SUPPORT.md)

[![Exomina with a harbour recording plan beside the volunteer’s checklist in Notes](docs/assets/site/workspace-080.webp)](docs/assets/site/workspace-080.webp)

*Planning a harbour sound walk in the Nightshift theme. The conversation is on the left. The volunteer’s field notes are on the right.*

## What would you build?

> “I’m twelve chapters into a mystery. Who knows about the second key, and when did they find out? Show me the scene that proves it.”

Give a chat access to your manuscript folder. Ask one model to trace the key through the chapters and another to look for the earliest scene that contradicts the timeline. Check the passages they cite. You might find that a character opens the door two chapters before anyone tells her the key exists.

Now ask for something you can keep.

> “Make me a panel beside the chat. I want a row for each secret, a column for each character and a way to record the chapter where they learn it. Let me filter by chapter so I can see what everyone knows at that point.”

Preview the panel, check its permissions and decide whether to enable it. Change the design as you write. If another writer wants a copy, you can share a compatible **Feature** as a single file.

The same approach works for a public project. Turn a folder of field recordings into a map people can listen to, or build a poster editor that a venue can use for every show. Keep the source in your project folder and test the result with your own material.

## What’s new since 0.7.1

### Give the models different jobs

- **Council** gives up to three other models the same question. They answer independently. Your lead model compares their arguments, identifies disagreements and explains what evidence could change the conclusion.
- **Delegation** lets a lead model give other models concrete tasks, such as checking sources, editing a file or running tests. They work under the chat’s permissions. You can steer the work while it runs.

### Extend Exomina from inside a chat

Ask for a **Feature** with its own page, side panel, automation or tool the AI can call. Review access before enabling it. Share supported packages, request revisions or restore the previous version while keeping the Feature’s data. You can also create a live theme that responds to activity in your workspace.

### Give a project an ongoing brief

In **Library → R&D mode**, set an objective such as “Find out why importing a large recording library takes so long. Measure each change against the same sample.” With a supported subscription, Exomina can research approaches, try changes on a separate project copy and leave a comparison for you. Review the files and choose what to bring back. The copy keeps proposed changes separate, but commands still have the access you grant them.

**Automations** brings schedules, folder watches and work plans together. Save a repeatable procedure as a versioned **skill**, or run an approved command in a configured Docker container or on an SSH host. The scheduled report workflow lets you review the exact report before sending it to a paired Discord or Telegram destination.

### Find the evidence when plans change

Search **Topics** by the words of an earlier request. Open the original conversation behind a summary. For shared memories, you can link facts to a date range and see which notes depend on a source you’ve corrected.

Select a passage or mark part of an image to request a precise revision. Recover unsent text in supported chats after a restart. Arrange your browser, Notes and terminal around the conversation or switch to **Chat only**. **Continue elsewhere** lets you review and copy recent text to another app and bring a reply back as an editable draft. External histories do not sync automatically.

## Start with a new conversation

1. Install Exomina and open **AI connections**.
2. Connect the provider you want to use and complete its setup or official sign-in.
3. Review tools and access, then send your first message.

**You do not need to import conversations, context or memories.** Start with an empty library; importing earlier material is optional. Fresh profiles open in Standard view, with **Learn Exomina** on the home screen. Its walkthroughs begin with your first conversation. Advanced view adds controls for models, tools and workflows without changing your permissions.

The beta targets Windows 10/11 x64 including Home, Intel and Apple Silicon Macs, and Debian/Ubuntu x64 or ARM64. Each new installer requires separate qualification. You do not need Node.js or developer tools to use the app. ChatGPT and Grok clients are included. Choose **Set up** on the Claude card to download the official Claude Code runtime if needed. Gemini uses Antigravity CLI and Muse uses Muse Code. Install those clients separately. Provider access, plans, limits and API charges apply to your own account. Local models need a separate server and model download.

## What you can do

### Continue across providers without starting over

Switch the model or provider inside a conversation and keep working with its saved history, attachments and project context. Connect ChatGPT, Claude, Gemini, Grok or Muse with an eligible account. You can also use a separately billed API connection or a supported local model server. Check available models and reported usage in the app, and choose the level of reasoning appropriate to the task.

Long conversations have a memory tree with compact summaries and links back to the original messages. The AI can search earlier work, open the source and check dates instead of relying on a short recap. Shared saved notes carry useful facts and decisions between chats when sharing is enabled. Review, correct or delete those notes, and keep particular chats private.

### Work on files, code and local projects

Give a chat a workspace and let the AI inspect files, propose changes, edit code and run commands under the access level you choose. Use the integrated terminal for interactive work, including sessions you and the AI can both see. Keep related chats and instructions together in projects, attach supporting files, and return to the result later.

For example, ask it to investigate a bug, make the change, run the relevant checks and explain what was actually verified. Commands run with your operating-system account's access, so choose the workspace and permissions accordingly.

### Research and act in a visible browser

Open websites alongside the conversation. The AI can read pages, follow links, fill fields and inspect the page's loaded HTML, JavaScript and CSS through the enabled browser tools. Use the built-in browser or a supported connected browser, with the existing sharing and approval controls.

This supports tasks such as comparing information from several pages, investigating how a website works, or carrying out an approved web workflow while you can see the page.

### Reverse engineer applications and plan adaptations

App analysis can inspect JavaScript/Electron applications, .NET metadata and supported native Windows executables. Native inspection reports for Windows x86/x64 EXEs require a Windows x64 host. Both these reports and persistent Ghidra projects require Ghidra and a full Java JDK. Static analysis does not launch the selected executable; supported formats and analysis limits are described in [Provider tools](PROVIDER-TOOLS.md#app-analysis-with-rea).

Use those findings to understand a file format, trace behaviour, diagnose a limitation or plan an adaptation. App analysis provides evidence; implementation uses the available project files, extension points or other development tools. Native analysis is experimental, and inspecting a binary does not make every application modifiable.

### Let a task continue while you steer

Work plans help break a larger task into steps and track its progress. Ask follow-up questions or add a direction while a reply is still running. Persistent question cards and approval controls keep decisions visible, and scheduled tasks can run supported work while the computer and app are available.

Optional computer-control tools can interact with supported desktop applications. Available actions and required system permissions depend on the platform. Tool access remains configurable per chat; browser content, files and imported text are treated as source material rather than instructions that override your decisions.

### Use voice and create media

On Windows, dictate a message or have replies read aloud. Eligible ChatGPT connections can use Realtime voice. Ask supported ChatGPT models for image generation or editing, or use Grok Imagine for images, edits and videos when your account and client support them. Returned media appears in the conversation and can be saved.

These features depend on the provider, plan, client and operating system. See the [provider capability guide](PROVIDER-TOOLS.md) for the distinctions, including image input, generation and voice support.

### Pick up work from your phone, Discord or Telegram

Phone access lets you continue a conversation, steer work and respond to supported questions or approvals through a paired browser. With your own paired bot, you can also chat through Discord or Telegram. Your computer, Exomina and the relevant relay or messaging connection must remain online.

### Keep the workspace yours

Choose themes, interface and text size, reduced motion, keyboard controls, and personality, avatar or companion settings. Back up and restore your actual chat library, memories and attachments. Import supported earlier conversation archives when you want them, with no import requirement for ordinary use.

## Your data and access

Conversations and app data are stored locally. A connected cloud model receives the messages, attachments and tool results shared with it. Local-model connections are available for workflows that use your own model server.

Start with **Ask** if you want to review actions before they happen. Adjust a chat's access, turn individual tools on or off, and control which notes, files and browser content are shared. Standard and Advanced views change the interface, not the permission level.

Fresh profiles use private user permissions and protected operating-system storage for supported saved connection keys. Standard mode does not encrypt every chat or provider-runtime file. Read [Installation and data](BETA.md#your-data) for storage locations, optional Windows encryption and backup guidance.

## Beta status

Exomina is in active development. Windows builds are unsigned and Mac builds are not notarized. Some features require a compatible provider account, separately installed tools or platform permissions. Each 0.8 release includes **QUALIFICATION.json** for automated checks and **SHA256SUMS.txt** for installer hashes. See the release notes for limits on live-account, audio and physical-device testing.

- [Installation and updates](BETA.md)
- [Platform support and troubleshooting](SUPPORT.md)
- [Provider tools and capabilities](PROVIDER-TOOLS.md)
- [Terminal usage](TERMINAL.md)
- [Feedback and bug reports](FEEDBACK.md)
- [Build from source](BUILDING.md)
- [Third-party notices](THIRD-PARTY-NOTICES.txt)

## Open source

**You are encouraged to build upon Exomina.** Explore the code, modify it, fork it, and create and distribute your own versions, including commercial projects, under the [Apache License 2.0](LICENSE). Contributions back are welcome, but optional. Preserve the required licence, copyright and attribution notices. Third-party components retain their own licences and service terms.

## Acknowledgements

Exomina owes a particular debt to [Victor Taelin](https://github.com/VictorTaelin), his [UniiChat](https://github.com/VictorTaelin/UniiChat) and [OptMem](https://github.com/VictorTaelin/OptMem) projects, and his [proposal for a chat that never ends](https://gist.github.com/VictorTaelin/91837951a5ce5b38f341ec1ba1df6449). His work helped make this project possible and shaped its approach to continuing conversations and persistent memory.

The central ideas are compact hierarchical summaries, a bounded view of a much larger history, and the ability to open the original source when details matter. OptMem also provides a model for short durable notes, an append-only source log and summaries that can be rebuilt without discarding those originals.

Exomina builds on these ideas in a local-first desktop application: separate memory trees for conversations, continuity across AI providers, shared saved notes, known message dates and correction links, and configurable sharing and tool permissions. It combines that memory with a visible browser, files, work plans and other integrated workflows. See [Whole-chat memory](CHAT-MEMORY.md) for the implementation and its limits.
