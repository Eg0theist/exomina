# Exomina 0.8

**One local workspace. Every AI. Memory that proves its sources, and an app you can reshape in chat.**

Exomina is a free, open-source desktop app where **ChatGPT, Claude, Gemini, Grok, Muse Code, hosted APIs and local models** work together in the same chat, on the same files, with real tools on your computer, under permissions you control.

Hit a usage cap, want an independent second opinion, or need a custom tool the app never shipped? Switch models beside **Send** and keep moving without starting over.

**[Download 0.8.0](https://github.com/Eg0theist/exomina/releases/tag/v0.8.0)** · [Quick start](START-HERE.txt) · [Build from source](BUILDING.md)

[![Exomina showing ChatGPT and Claude working in the same chat with live usage meters, Memory on, Council, and Ask before acting](docs/assets/site/night-city-chat.png)](docs/assets/site/night-city-chat.png)

*Illustrative chat based on a real game-modding bug: ChatGPT proposes an approach, you switch to Claude to stress-test it, and the next turn writes the failing test and fix without re-explaining a thing.*

## Why Exomina exists

Most AI tools lock your project inside one vendor's chat box, lose track of what you decided weeks ago, and leave you copy-pasting code, logs and screenshots between tabs.

| Ordinary AI apps | Exomina |
| --- | --- |
| **One vendor per thread.** Hit a limit or hit a wall, start over elsewhere. | **Switch AIs mid-chat.** Swap across subscriptions, APIs and local models beside Send, or turn on automatic usage fallback. History, files and tools stay put. |
| **One model grading its own homework.** Ask a chatbot to critique itself and it often agrees. | **Blind Council & Delegation.** Ask up to three other AIs independently without letting them see each other's replies, or delegate parallel work to helper models. |
| **Context rot and blurry summaries.** Old chats get truncated or flattened into claims you cannot verify. | **Zoomable tree memory.** An append-only local journal plus a binary tree of summaries lets any AI skim months of work and zoom straight down to your exact dated words. |
| **A text box stuck in a browser.** Copy files, errors and command output by hand. | **Real tools on your PC, under your rules.** Shared live terminals, watchable browser, project files, binary analysis, desktop control and phone bots with per-chat permissions. |
| **Work stops when you close the tab.** | **Autonomous R&D & Schedules.** Leave a standing brief running in an isolated project copy on a compatible local or cloud model, then review the diffs yourself. |
| **A frozen interface.** Wait for someone else to ship the panel or workflow you need. | **Moldable UI in conversation.** Build sandboxed side panels, full pages, custom AI tools and living themes right inside Exomina, with zero restart. |

## 1. Put several AIs on the same project

Connect **ChatGPT**, **Claude**, **Gemini**, **Grok**, **Muse Code**, hosted APIs (**OpenAI, Anthropic, Gemini, xAI**), or **Your own AI** (**Ollama, LM Studio, OpenRouter** or any OpenAI-compatible server). One connection is enough to start; add more whenever you want.

- **Switch models without starting over:** Pick another AI beside **Send** anytime, or enable **Automatic usage fallback** so even multi-hour tasks hand off mid-turn with refreshed briefings, recent tool history, the live Task Board, open follow-ups and fresh shared memory.
- **Ask Council for independent judgment:** Turn on **Council** and up to three other connected AIs investigate your prompt without seeing each other's answers. On supported connections they can inspect your files, chat memory and browser with read-only tools. Your lead AI maps where they agree, where they split and what check settles the disagreement.
- **Delegate parallel work:** Keep your strongest model on planning and review while faster or higher-allowance helpers search files, edit code and run tests in parallel under the same chat permissions.

## 2. Memory that remembers months and shows its sources

Long projects outgrow what any AI can read at once. Sliding windows drop the beginning of the story, while flat summaries quietly blur away the one detail that mattered.

```text
Months of work (bounded chronological view any AI can read fast)
  |-- [Weeks 1-4 summary]
  |     |-- [Nov 18-20: quest marker design] -> zoom -> exact dated message & file path
  |     `-- [Nov 21-24: sync & networking tests]
  `-- [Recent turns + exact keyword recall for filenames, IDs and errors]
```

With **[Remember the whole chat](CHAT-MEMORY.md)** on, Exomina keeps an append-only local journal for every saved chat and pairs older passages into a persistent binary tree of summaries (catching up older chats in the background with spare subscription allowance). **Every branch leads back to your original words.** Any AI you switch to can skim weeks of history, search verbatim for a filename or error, and zoom straight down to check whether you later reversed a decision.

Turn on **Shared memory** to carry durable decisions and preferences across chats. Private chats stay out. You can also import and search past conversations from ChatGPT, Claude, Gemini and Grok.

## 3. Real hands on your computer, under per-chat control

Every chat has its own permission chip beside **Send**: **Read only**, **Ask before acting** (default), **Auto-accept edits**, or **Full access**, backed by saved allow and deny rules where deny always wins. Keep one chat strictly read-only while another builds a feature.

- **Project folders and [shared terminals](TERMINAL.md):** Work directly on local code and files, watch commands run in a live terminal, type into it or stop the work at any moment.
- **Watchable browser:** Research in Exomina's built-in browser or connect your own signed-in Chrome or Edge tab, with downloads governed by your chat permissions.
- **Live steering for long tasks:** Track progress in a live Task Board, answer interactive questions, and send mid-run follow-ups that receive quick read-only answers while steering the active job.
- **[App analysis](PROVIDER-TOOLS.md#app-analysis-with-rea) with REA and Ghidra:** Inspect JavaScript/Electron apps, .NET assemblies and Windows x86/x64 executables without launching them. Persistent [Ghidra projects](PROVIDER-TOOLS.md#ghidra-projects-within-app-analysis) let an AI trace functions and save clearer names and comments with recovery checkpoints (experimental native EXE support requires Windows x64, Ghidra and a full JDK).
- **Desktop, voice, media and phone:** Optional desktop computer use, Windows dictation and ChatGPT Realtime voice, native image and video generation where your plan supports it, and private Telegram or Discord bots to check status or approve actions away from your desk.

## 4. Shape the app itself in conversation

Wish your workspace had a custom timeline, character tracker, diff reviewer, simulator or research map beside your chat? Ask for it in plain language.

**Exomina Features** let you build live side panels and full pages right inside Exomina, complete with custom tools that *any* AI you switch to can read and call. Try a preview, review its permissions before enabling it, revise it in chat, or share it as a single file while your own data stays local.

You can even redesign the room you work in.

[![Meridian, a custom Exomina theme built with Blender. A radar display tracks two live tasks at an Alpine observatory.](docs/assets/site/meridian-desk.webp)](docs/assets/site/meridian-desk.webp)

*Meridian, a custom Exomina theme built with Blender. The keys move as you type, and the radar tracks live chats and R&D work.*

## 5. Keep work moving while you step away

Give **[R&D](PROVIDER-TOOLS.md#choosing-an-ai-for-rd)** a standing brief, pick a compatible subscription, API or local model, and set usage reserves or daily step limits. R&D investigates problems and tests fixes inside an **isolated project copy** while Exomina stays open, leaving diffs and test results for you to review and decide what to keep.

<details>
<summary><strong>Real result: Exomina's R&D speeding up Exomina itself</strong></summary>

Memory Review kept parsing the same notes repeatedly. On a dense set of sample notes, R&D's proposed fix cut median review time from **126 ms to 24 ms**. All four local test sets returned identical results. A separate lookup with 9,699 dependent notes took 2.2 ms longer.

</details>

Keep drafts and ideas in **Notes** (private until you allow AI access per note), and set up **Scheduled tasks** to run recurring checks and deliver results to your desktop, Telegram or Discord.

## What people build with Exomina

- **Personal software that replaces awkward subscriptions:** Build a writing studio that tracks your chapters and characters, a client and invoicing tool shaped around how you actually work, or one private dashboard over your own files, and keep evolving it as you use it.
- **Game mods and software fixes, even without a mod kit:** Investigate how an unsupported game or desktop app behaves using REA and Ghidra without running it, catch multi-file edge cases by switching AIs mid-debug, and keep safe backups at every step.
- **Ambitious creative and technical projects end to end:** Sync twelve phone recordings from a live concert in a shared terminal, build and test software across multiple models in parallel (we build Exomina itself inside Exomina), or drive local creative tools like Blender and Unreal Engine.

<details>
<summary><strong>See a clip Exomina built with Blender and Unreal Engine</strong></summary>

[![A copper moth scatters into thousands of loose pages that trace the shape of its wings again.](docs/assets/site/imago.webp)](docs/assets/site/imago.webp)

*IMAGO · A short loop adapted from the launch film. With our permission, Exomina drove Blender and Unreal Engine on our PC to model the moth, build the archive library and write the animation code.*

</details>

## Get started

1. **[Download Exomina 0.8.0](https://github.com/Eg0theist/exomina/releases/tag/v0.8.0)** ([installation guide](BETA.md)) on Windows, macOS or Debian/Ubuntu.
2. Choose **Connect AI** and sign in to one supported subscription, add an API key, or point **Your own AI** at a local model server ([setup, tools and costs vary by connection](PROVIDER-TOOLS.md)).
3. Pick a project folder you haven't opened in months, start in **Read only**, and ask:

> What was I trying to build here? Show me the last thing you can prove worked, where I got stuck, and one concrete step I could finish tonight.

When you are ready for edits or commands, switch the chat chip to **Ask before acting** so every change waits for your approval.

<details>
<summary><strong>What stays on my computer? What can run without me?</strong></summary>

Your library and chats live on your computer. Cloud AIs receive the prompts and context you share, including relevant memory, files and tool results. Background summaries can send older chat text and use your subscription allowance. R&D and scheduled tasks need an awake computer with Exomina open. A daily API step limit is not a spending limit; set budgets with your provider. Commands run with your account permissions and can reach outside a project copy.

</details>

[Privacy and backups](BETA.md#your-data) · [Feedback](FEEDBACK.md) · [Apache 2.0 licence](LICENSE)

Exomina's memory design draws on Victor Taelin's [UniiChat](https://github.com/VictorTaelin/UniiChat) and [OptMem](https://github.com/VictorTaelin/OptMem).
