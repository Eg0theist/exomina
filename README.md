# Exomina 0.8

**Change models. Keep the conversation.**

Exomina is a free, open-source desktop workspace for working with AI over the life of a project. Write, research and build software with AI. Keep the history on your computer, bring another model into the same chat and give it access to the parts of your project you choose.

**[Download the public beta](https://github.com/Eg0theist/exomina/releases)** · [Website](https://exomina.egotheist.org/) · [Quick start](START-HERE.txt) · [Installation](BETA.md) · [Platform support](SUPPORT.md)

[![Exomina with a harbour recording plan beside the volunteer’s checklist in Notes](docs/assets/site/workspace-080.webp)](docs/assets/site/workspace-080.webp)

*Planning a harbour sound walk in the Nightshift theme. The conversation is on the left. The volunteer’s field notes are on the right.*

## Come back to a decision, even weeks later

“Why did we move the recording session to dawn?” Find the original question in **Topics**, reopen the exchange and check the ferry timetable in the browser beside it. Share the field notes with the AI and ask it to turn the new plan into a checklist. If you switch models halfway through, you can carry on in that chat.

That continuity matters just as much when you’re revising a novel or tracking down the change that broke a build. Exomina keeps the original messages behind its summaries. You can check who said what, when a decision changed and which evidence it rested on.

## Take the work beyond the conversation

- **Get a second opinion.** Ask Council to compare approaches across connected models. Look for the point they disagree on and the test that could settle it.
- **Work on the actual project.** Let the AI read a folder, propose an edit and run a test in a terminal you can watch. Ask a follow-up or change direction while the work continues.
- **Make a tool you can keep.** Ask for a recording log with a row for each stop, a place for take numbers and a checkbox for missing audio. Preview it beside the chat, review its permissions and decide whether to enable it. You can share compatible Features with other people.
- **Repeat a useful process.** Save a procedure as a skill or schedule a recurring task. A folder watch can start a review when new files arrive. Exomina and the computer need to be available for scheduled work.

Connect ChatGPT, Claude, Gemini through Antigravity, Grok, Muse or a supported local model server. You supply the account or server. Provider plans and limits apply. Cloud services process the content you share with them. [See which tools each connection supports](PROVIDER-TOOLS.md).

You can also build a standalone application. Start with one part you can try, such as a searchable catalogue of recordings. Give Exomina a project folder, describe how you want the catalogue to work and ask it to build and test a first version. As you use it, bring real examples back to the same conversation and refine it there.

## What changed in 0.8

**Arrange the workspace around the task.** Put Notes or a browser beside the conversation, open a terminal below it, or give the whole window back to your draft. Standard view keeps routine progress brief and brings questions forward. Open the work history for the details.

**Revise in place.** Recover an unsent draft after a restart. Open an image at full size and mark the region you want changed, or select a passage in a reply to explain exactly what needs another pass.

**Find your way through long projects.** Search Topics using the words in a request, even before a section has a title. Use **Context → Continue elsewhere** to review text before copying it into another app. Bring a response back as an editable draft. External chat histories do not sync automatically.

**Review and repeat work.** Council highlights disagreements that could change its recommendation. Automations brings schedules, watches and work plans together. Editing a schedule clears obsolete delays. Library backups retain model choices. Workspace edits preserve UTF-8 formatting and check for conflicting changes.

## Start with a new conversation

1. Install Exomina and open **Connections**.
2. Connect the provider you want to use and complete its setup or official sign-in.
3. Review tools and access, then send your first message.

**You do not need to import conversations, context or memories.** Start with an empty library; importing earlier material is optional. Fresh profiles open in Standard view, with **Learn Exomina** on the home screen. Its walkthroughs begin with your first conversation. Advanced view adds controls for models, tools and workflows without changing your permissions.

The current beta provides installers for Windows 10/11 x64 including Home, Intel and Apple Silicon Macs, and Debian/Ubuntu x64 or ARM64. Each new installer requires separate qualification. You do not need Node.js or developer tools to use the app. ChatGPT and Grok clients are included. Claude is an opt-in connection through your own official Claude Code client; Antigravity and Muse need their clients installed separately. Provider access, plans, limits and API charges apply to your own account. Local models need a separate server and model download.

## What you can do

### Continue across providers without starting over

Switch the model or provider inside a conversation and keep working with its saved history, attachments and project context. Use subscription connections, separately billed API connections, or a supported local model server. Check available models and reported usage in the app, and choose the level of reasoning appropriate to the task.

Long conversations have a memory tree with compact summaries and links back to the original messages. The AI can search earlier work, open the source and check dates instead of relying on a short recap. Shared saved notes carry useful facts and decisions between chats when sharing is enabled. Review, correct or delete those notes, and keep particular chats private.

### Work on files, code and local projects

Give a chat a workspace and let the AI inspect files, propose changes, edit code and run commands under the access level you choose. Use the integrated terminal for interactive work, including sessions you and the AI can both see. Keep related chats and instructions together in projects, attach supporting files, and return to the result later.

For example: ask it to investigate a bug, make the change, run the relevant checks and explain what was actually verified. Commands run with your operating-system account's access, so choose the workspace and permissions accordingly.

### Research and act in a visible browser

Open websites alongside the conversation. The AI can read pages, follow links, fill fields and inspect the page's loaded HTML, JavaScript and CSS through the enabled browser tools. Use the built-in browser or a supported connected browser, with the existing sharing and approval controls.

This supports tasks such as comparing information from several pages, investigating how a website works, or carrying out an approved web workflow while you can see the page.

### Reverse engineer applications and plan adaptations

App analysis can inspect JavaScript/Electron applications, .NET metadata and supported native Windows executables. Native Windows x86/x64 EXE inspection and persistent Ghidra projects require a separate Ghidra installation and full Java JDK. Static analysis does not launch the selected executable; supported formats and analysis limits are described in [Provider tools](PROVIDER-TOOLS.md#app-analysis-with-rea).

Use those findings to understand a file format, trace behaviour, diagnose a limitation or plan an adaptation. App analysis provides evidence; implementation uses the available project files, extension points or other development tools. Native analysis is experimental, and inspecting a binary does not make every application modifiable.

### Understand and clean up storage

The Storage view shows large folders and files, file types, ages and cleanup candidates. Review an AI's proposed cleanup or select items yourself. Deletion uses a confirmation step and defaults to the Recycle Bin where supported.

### Let a task continue while you steer

Work plans help break a larger task into steps and track its progress. Ask follow-up questions or add a direction while a reply is still running. Persistent question cards and approval controls keep decisions visible, and scheduled tasks can run supported work while the computer and app are available.

Optional computer-control tools can interact with supported desktop applications. Available actions and required system permissions depend on the platform. Tool access remains configurable per chat; browser content, files and imported text are treated as source material rather than instructions that override your decisions.

### Use voice and create media

On Windows, dictate a message or have replies read aloud. Eligible ChatGPT connections can use Realtime voice. Ask supported ChatGPT models for image generation or editing, or use Grok Imagine for images, edits and videos when your account and client support them. Returned media appears in the conversation and can be saved.

These features depend on the provider, plan, client and operating system. See the [provider capability guide](PROVIDER-TOOLS.md) for the distinctions, including image input, generation and voice support.

### Pick up work from your phone or Discord

Phone access lets you continue a conversation, steer work and respond to supported questions or approvals through a paired browser. Discord has its own paired-account access level and a `/help` command. Your computer, Exomina and the relevant relay or messaging connection must remain online.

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
