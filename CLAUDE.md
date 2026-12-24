# Helm project instructions

- **Names:** the project is Helm, and its web app will live at `helm.kedgeline.com`. "Halo" means only the Brilliant Labs glasses and their SDK.
- The GitHub repo, `ops-kedgeline/helm-kedgeline`, is public. Keep tokens, personal details and local user paths out of every file.
- **Keep `docs/spec.md` current.** Every major change updates it in the same piece of work: a new or removed part, feature, route, tool, setting, table or outside service, or a change to how the parts talk. Update "Last updated", add a line under "Changes", and add one under "Decisions" when a choice was made.
- **Keep `README.md` current** in the same way: "What works today", the commands, and the lists of folders and documents. It is for someone who sees the project for the first time.
- **Tests come with the code.** Every new or changed function gets a test in the same piece of work, including what happens when it fails. A bug gets a test that fails without the fix.
- `docs/contract.md` and `shared/contract.ts` define how the parts talk. Change them first, then the parts.
- **Battery comes first.** Check anything that reaches the glasses against `docs/battery-rules.md`.
- Before calling a change done, run `check.py` with the project's Python (`.venv/bin/python`, on Windows `.venv\Scripts\python`). It runs every test suite.
- **Push straight to `main` until the proof of concept is complete.** Commit each finished piece of work and push it without asking, once `check.py` passes and `gitleaks git --staged` finds nothing. If the run on GitHub fails, fix that first. After the proof of concept, work moves to feature branches and pull requests.
