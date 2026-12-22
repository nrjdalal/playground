## What it does

`app-install` carries a routine for a session that installs, moves, updates, or removes an app on a factory machine, so the app starts the way the owner starts it, and tells the session to call an app ready only with launch proof.
On Ubuntu, `kernel.apparmor_restrict_unprivileged_userns` lets an app make an unprivileged user namespace only at a path an AppArmor profile grants `userns` to, so a Chromium- or Electron-based app quits at its first real start when no profile covers its installed path, printing "No usable sandbox!".
The skill carries the repo's own `bwrap-userns` lesson for Claude Code's sandbox into a general install, and adds the menu entry and the launch proof an owner's start needs.

## When to reach for it

A session loads it on its own before it installs, moves, updates, or removes an app, a browser, or any build the owner opens, when the owner asks for a default in one, before it proposes a change to trust or a setting, and before it reports one ready, installed, or live.

| Case                                                   | What the skill does                                                                                                                                                                      |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A change to trust or a setting is about to be proposed | Reads the code that judges it, then every store it touches, tests the change in a throwaway profile against the real page, and proposes only what that test showed                       |
| An app with a sandbox has no profile covering its path | Adds or extends an AppArmor profile granting `userns,` to the path, loading it, and sends the `/etc` write to the owner as one Inbox root step                                           |
| The app is at its installed path                       | Launches it with its sandbox on and its real settings, in a profile folder of its own, keeping the exit status or a screenshot, and never with `--no-sandbox`                            |
| The install writes a `.desktop` entry                  | Keeps its 644 mode, runs `update-desktop-database`, and gives an app the owner expects to see a spot on page 1 of Show Apps through `app-picker-layout`                                  |
| The owner asks for a default in a build                | Carries it as a patch in the build's series behind its own dry-run gate, writes the profile preferences as the fallback while the browser is closed after dated backups, and checks both |
| A removal on a DGX OS machine                          | Saves the package state, reads `apt-get -s autoremove`'s list, and stops on a hit for `nvidia`, `cuda`, `linux-`, `dgx`, `gdm`, `gnome`, `ssh` or `network` before anything runs         |
| The skill has finished                                 | Reports the app ready or installed only with the launch and its evidence, otherwise built or staged                                                                                      |

## The launch proof

A version print, a `--help`, or a run from the build folder proves the build, not the install, since a build can print its version and still fail at its first real start.
Ready is claimed only after the app launches at its installed path, as the owner's user, with its sandbox on and its real settings, in a profile folder of its own.
Before a feature is called missing from a build, the build's own tree and binary are grepped for it and the check runs on what turns it on, since a fresh profile proves only the defaults.
A protected video counts as playing only with a non-black frame and a moving currentTime, not a page shot alone.

## A default the owner asked for

A default the owner asks for in a browser build is kept in two places.
The build carries it as a patch in its patch series, each patch behind its own dry-run gate, so every rebuild keeps it and a patch that stops applying stops the build.
The profile carries the matching preferences, the fallback that needs no rebuild, written only while the browser is closed and after dated backups of the profile's state files: the session waits for the owner to close it and sends it no signal unless the owner asks for the restart, then one clean quit of the browser's own process, found from its profile lock and never by name.
Each is checked: the preferences read back after the next start, and the feature is tested in a throwaway profile, seeding the consent the feature's own code reads, found in its source and named by file and function, and restarting that profile's browser once where a part it needs loads only at the next start; the seed is right once the feature's blocking message clears.

## It's working if

- A proposal to change trust or a setting cites the code that judges it, each store's measured state and a throwaway profile's test, so the owner never approves a change that changes nothing.
- A session on Ubuntu reads the setting and lists `/etc/apparmor.d/` before it installs, rather than printing a version.
- The app opens at its installed path with no "No usable sandbox!"
  message, and stderr holds no sandbox or permission error.
- The entry is 644 and the app shows in Show Apps where the owner expects it.
- A default the owner asked for survives a rebuild through its patch, and its preferences read back after the next start.
- A report says built or staged until the launch is proven, then ready with the launch and its evidence cited.

## Where it fits

A core skill beside [agent-desktop](../../extensions/core/skills/agent-desktop/SKILL.md) for apps the accessibility tree drives, and beside the `bwrap-userns` root step that already applies the lesson to Claude Code's own sandbox.
