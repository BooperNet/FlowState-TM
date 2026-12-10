# GitHub Integration

Learn how to use FlowState TM's GitHub integration for version control and team collaboration.

## What You'll Learn

- Connecting FlowState to GitHub
- Understanding the `.threat-models` folder convention
- Committing threat models to GitHub
- Opening pull requests for review
- Loading threat models from GitHub
- Using extra files (diagrams and markdown)
- Alternative: Using standard git commands

## Why Use GitHub Integration?

GitHub integration provides:

- **Version Control:** Track all changes over time
- **Team Collaboration:** Share models with your team
- **Backup:** Your models are safely stored in the cloud
- **Review Process:** Use pull requests to review changes
- **Automation:** Integrate with CI/CD pipelines

## Setup

### Connecting GitHub

FlowState reaches GitHub through the **FlowState GitHub App**. You don't create or paste any tokens.

The first time you use a GitHub feature, FlowState asks you to connect:

1. Click **Connect GitHub**. GitHub opens in a new tab.
2. Review and authorize the App. The tab reports back and closes.
3. Back in FlowState, the action you started continues.

### Choosing Repositories

FlowState only sees repositories where the App is installed. To add or remove repositories, use **Choose which repositories FlowState can access** (in the connect prompt, below the repository lists, and in **Settings → GitHub Settings**). The repository list refreshes when you're done.

The App can read and commit files and read issues, nothing else. It acts as you, so commits show your name, and it can never reach a repository you can't.

> **Security:** FlowState's GitHub tokens expire after 8 hours and are refreshed automatically. They're stored encrypted on the FlowState server and never sent to your browser. Disconnect any time under **Settings → GitHub Settings**, or revoke the App on GitHub under **Settings → Applications**.

## The `.threat-models` Folder Convention

FlowState uses a **`.threat-models`** folder convention in your repositories:

### Why This Matters

- **Commits:** When you commit via FlowState, files are stored in `.threat-models/` or its subfolders
- **Loading:** When loading from GitHub, only files in `.threat-models/` are shown
- **Manual commits:** If you commit files using git CLI, place them in `.threat-models/` to make them accessible via the integration

### Folder Structure Examples

```
your-repo/
├── .threat-models/
│   ├── web-app.yaml
│   ├── api-gateway.yaml
│   ├── backend/
│   │   ├── auth-service.yaml
│   │   └── payment-service.yaml
│   └── prod/
│       └── infrastructure.yaml
├── src/
└── README.md
```

**Valid paths:**
- `.threat-models/web-app.yaml`
- `.threat-models/backend/api-gateway.yaml`
- `.threat-models/prod/payment-service.yaml`

> **Tip:** Organize threat models by environment, component, or team using subfolders within `.threat-models/`.

## Committing Threat Models to GitHub

### First Commit

1. Create or work on your threat model in FlowState
2. Click **Save** (💾) or press **⌘S** / **Ctrl+S**
3. The commit modal opens
4. Fill in the details:
   - **Repository:** Select owner/repo from the dropdown
   - **Branch:** Choose the target branch
   - **Path:** Specify the file path starting with `.threat-models/`
     - Example: `.threat-models/api-gateway.yaml`
   - **Commit message:** Write a descriptive message
     - Good: "Add authentication threats to API gateway"
     - Avoid: "Update"
5. (Optional) Check **Include diagram PNG** or **Include markdown file**
6. Click **Commit**

Your file is committed! The navbar shows a 🔗 icon with the repository name.

### Subsequent Commits

Once you've committed a file:

1. Make changes to your threat model
2. Press **⌘S** / **Ctrl+S** or click **Save**
3. The commit modal opens with settings pre-filled
4. Update the commit message
5. Click **Commit**

FlowState remembers your repository, branch, and path for quick commits.

### Opening a Pull Request

To get changes reviewed before they reach a branch, or to save to a protected branch like `main`:

1. Open the commit modal and pick the repository, the branch to merge into, and the path
2. Check **Commit to a new branch and open a pull request**
3. Keep or change the suggested branch name (e.g. `threat-model/api-gateway-20261210`)
4. (Optional) Check **Open as a draft**
5. Click **Commit & Open Pull Request**

FlowState creates the branch from the latest commit of the base branch, commits your files there, and opens the pull request with your commit summary as its title and your description as its body. The modal then links to the pull request.

The model now points at the new branch, so later commits go there and update the same pull request. **GitHub Settings → Current File** links to it. Once the pull request is merged, load the file from the base branch again to continue there.

Pull requests are opened as you, so the same review rules apply as for any pull request you open yourself.

### Extra Files

When committing, you can include additional files:

**Diagram PNG:**
- Exports the data flow diagram as a high-resolution image
- Stored alongside your YAML file (e.g., `api-gateway.png`)
- Perfect for documentation and presentations

**Markdown file:**
- Generates a complete markdown report with:
  - Threat model metadata
  - Component and asset tables
  - Threat and control tables
  - Embedded diagram
- Stored alongside your YAML file (e.g., `api-gateway.md`)
- Great for GitHub README or wiki pages

**Example commit:**
```
.threat-models/
  ├── api-gateway.yaml      # The threat model
  ├── api-gateway.png       # Diagram image
  └── api-gateway.md        # Markdown report
```

## Loading Threat Models from GitHub

Once threat models exist in your repository:

1. Click **New** (+) → **Load from GitHub**
2. If prompted, connect GitHub
3. Browse your repositories:
   - Select the repository
   - Select the branch
4. Choose a threat model from the `.threat-models` folder
5. Click to load it

The threat model loads with GitHub as the active save source. Any saves will commit back to the same file.

### Switching Repositories or Branches

To work on a different repository or branch:

1. Click **New** (+) → **Load from GitHub**
2. Select a different repository or branch
3. Load the desired threat model

## GitHub Settings

Access GitHub settings from the navbar:

1. Click the **Settings** (⚙️) icon
2. Navigate to **GitHub Integration**

Options:
- **Change domain:** Switch between GitHub.com and GitHub Enterprise
- **Connection:** See which GitHub account is connected, connect, or disconnect
- **Repositories:** Choose which repositories FlowState can access
- **View connected repo:** See current repository details

## Using Standard Git Commands

You don't need the GitHub integration to version control threat models:

### Workflow

1. **Export:** Use **Save → Download YAML** and put the file in a git-controlled folder
2. **Commit with git:**
   ```bash
   # Add the file
   git add .threat-models/my-threat-model.yaml
   
   # Commit with a message
   git commit -m "Add authentication threats"
   
   # Push to remote
   git push origin main
   ```

3. **Works with any platform:**
   - GitHub
   - GitLab
   - Bitbucket
   - Azure DevOps
   - Self-hosted git servers

### Benefits

- More control over commits
- Works with any git hosting platform
- Supports advanced git workflows (rebase, squash, etc.)
- No GitHub connection required

### Recommendation

Place files in `.threat-models/` if you might want to use the GitHub integration later:

```bash
git add .threat-models/my-threat-model.yaml
```

## Best Practices

### Commit Messages

Write clear, descriptive commit messages:

✅ **Good:**
- "Add data encryption threats for customer database"
- "Update authentication controls with MFA requirements"
- "Initial threat model for payment processing service"
- "Fix typo in threat description"

❌ **Avoid:**
- "Update"
- "Changes"
- "wip"
- "asdf"

### Branch Strategy

**For teams:**
- Create feature branches for new threat models
- Use pull requests for review
- Merge to `main` after approval

**For solo work:**
- Commit directly to `main` for quick iterations
- Create branches for major revisions

### File Organization

Organize threat models logically:

**By component:**
```
.threat-models/
  ├── frontend/
  ├── backend/
  └── infrastructure/
```

**By team:**
```
.threat-models/
  ├── platform-team/
  ├── product-team/
  └── security-team/
```

## Troubleshooting

### A repository is missing from the list
- **Cause:** The FlowState App isn't installed on it
- **Fix:** Use **Choose which repositories FlowState can access** and add it

### "Repository not found"
- **Cause:** The App isn't installed on the repository, or you don't have access to it
- **Fix:** Add the repository to the App's installation

### "Cannot commit to branch"
- **Cause:** Branch is protected, or you can't push to it
- **Fix:** Check **Commit to a new branch and open a pull request** instead

### "File not found" when loading
- **Cause:** File is not in `.threat-models/` folder
- **Fix:** Move the file to `.threat-models/` in your repository

### Asked to connect again
- **Cause:** The App's authorization was revoked on GitHub, or not used for about six months
- **Fix:** Click **Connect GitHub** again
