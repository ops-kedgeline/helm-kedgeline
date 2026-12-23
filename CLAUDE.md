# Helm project instructions

- **Names:** the project is Helm, and its web app will live at `helm.kedgeline.com`. "Halo" means only the Brilliant Labs glasses and their SDK.
- The GitHub repo, `ops-kedgeline/helm-kedgeline`, is public. Keep tokens, personal details and local user paths out of every file.
- **Keep `docs/spec.md` current.** Every major change updates it in the same piece of work: a new or removed part, feature, route, tool, setting, table or outside service, or a change to how the parts talk. Update "Last updated", add a line under "Changes", and add one under "Decisions" when a choice was made.
- `docs/contract.md` and `shared/contract.ts` define how the parts talk. Change them first, then the parts.
- **Battery comes first.** Check anything that reaches the glasses against `docs/battery-rules.md`.
- Before calling a change done, run `.venv\Scripts\python check.py`. It runs every test suite.
