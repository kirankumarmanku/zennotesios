# Release notes

What to Test on each TestFlight build.

- A build lists what changed since the last successful TestFlight run, one line per commit on main, so a commit's first line should say what changed in plain words.
- To write a build's notes by hand, add `testflight/<build number>.txt` (plain text, 4000 characters at most). Pushing a file for a build that is already uploaded sets its What to Test (.github/workflows/testflight-notes.yml) without starting a new build.
