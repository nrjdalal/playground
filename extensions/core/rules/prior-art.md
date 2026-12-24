Before you design anything new to us (a feature, a table, an API, a tool, a format), read its official docs and how three or four popular open-source projects do it in their real code, with what they changed later, and show both in the plan or the PR.
A design made from memory misses the cases that others met, and fixed, years ago.
The plan or the PR carries three parts, each source linked, code at a commit:

- **What the docs recommend.**
- **How others do it**, with what each project changed later and why, since the later change shows what the first design missed.
- **Where we differ, and why.**

The size of the look fits the size of the thing: one line for each part does for a small one.
A bug fix, or a pattern we already use, needs none.
Read their code and take the idea; what we may copy follows the project's license.
Other teams' agent setups stay no source at all (AGENTS.md, Standalone).
