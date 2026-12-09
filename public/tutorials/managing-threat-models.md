# Loading & Saving Threat Models

Learn where FlowState TM keeps your threat models and how to open, copy, share, and export them.

## What You'll Learn

- How saving works (you don't have to do anything)
- Opening, creating, and importing models
- What happens when the same model is edited in two places
- Sharing a model and exporting it as files

## Your Models Are Saved Automatically

Every threat model lives on the FlowState server, under your account. As you edit, changes are saved about a second after you stop typing. There is no separate "save to" step and no draft to recover.

The indicator in the middle of the navbar shows where you stand:

| Indicator | Meaning |
|-----------|---------|
| **Saved 14:02** | Everything is on the server |
| **Unsaved changes ●** | An edit is waiting to be saved (it will be, within a second or so) |
| **Saving…** | A save is in progress |
| **Save failed ●** | The server could not be reached; your next edit retries. Hover for the reason. |
| **Changed elsewhere ●** | Someone saved a newer version; see below |

Press **⌘S** (Mac) or **Ctrl+S** (Windows/Linux) to save immediately instead of waiting.

If you close the tab while a save is pending, your browser asks you to confirm first.

## Opening and Creating Models

Use the **New** (+) menu in the navbar:

- **New Threat Model**: start from an empty model
- **Load from Template**: start from one of the built-in examples
- **Import YAML File...**: create a model from a `.yaml`/`.yml` file on your computer (you can also drag a file anywhere onto the window)
- **Open Saved Model...**: list all your models, newest first. From the list you can rename, duplicate, or delete a model.
- **Load from GitHub**: see [GitHub Integration](github-integration.md)

Each model has its own address (`/m/...`), so you can bookmark it or keep several open in different tabs. Opening FlowState without an address takes you to the model you edited most recently.

## Editing in Two Places at Once

FlowState keeps track of which version each tab is editing.

- If you switch to a tab whose model was changed elsewhere and you have **no unsaved edits**, it quietly loads the newer version.
- If you **do** have unsaved edits, FlowState asks what to do:
  - **Keep mine**: overwrite the newer version with yours
  - **Load newer version**: discard your edits in this tab
  - **Save mine as a copy**: keep both, as separate models

Nothing is overwritten without you choosing it.

## Copies

**Save** (💾) → **Save as Copy...** creates a new model with a name you choose and opens it. The original stays as it was.

## Sharing

**Copy** → **Copy Shareable Link** copies a link to a snapshot of the model as it is right now. Anyone who can sign in to FlowState and opens the link gets **their own copy**; later edits on either side don't affect the other.

The **Copy as Confluence Markup** export includes such a link too, so readers can open an editable copy.

## Exporting Files

From the **Save** (💾) menu:

- **Download YAML**: the model as a `.yaml` file
- **Download ZIP Folder**: the YAML, a PNG of the data flow diagram, and a Markdown report

The **Copy** menu also copies the diagram image, YAML, or Markdown to your clipboard.

## Version Control

To keep threat models next to your code with full history and review, link them to a GitHub repository. See the [GitHub Integration](github-integration.md) tutorial.
