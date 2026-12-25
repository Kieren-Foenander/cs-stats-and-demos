# CS Stats & Demos

CS Stats & Demos turns Counter-Strike 2 demos into match reports, 3D replays and movies. The omarCS plugin for the Omarchy shell uses its program.

## Language

**Demo**:
A Counter-Strike 2 replay file containing the event and entity history from which CS Stats & Demos derives a match report.
_Avoid_: Replay, recording

**Match Facts**:
The normalized, player-resolved rounds, events, shots, damage, and tick observations extracted from one demo. Match Facts contain no coaching or presentation decisions.
_Avoid_: Parsed data, dataframe, model

**Match Report**:
The persisted result for one player in one demo, including statistics, mechanics, sprays, coaching insights, and highlight candidates.
_Avoid_: Analysis payload, result object

**Engagement**:
A continuous interval beginning when a living enemy first becomes visible and ending with damage or expiry of the one-second window.
_Avoid_: Encounter, duel window

**Duel**:
One exchange of fire between the Match Report's player and a single enemy, from shortly before the first bullet to the last bullet or the kill.
_Avoid_: Fight, engagement

**Insights**:
Everything the coach reads out of one Demo beyond the Match Report: how each Round stood, every kill with what was against both players, and every grenade. Kept per Demo and worked out again when their version changes.
_Avoid_: Analysis, coaching insights

**Reason**:
A disadvantage a player had in a kill, found by a fixed rule and shown with its evidence, such as being flashed or low on health.
_Avoid_: Cause, mistake

**Round Odds**:
The chance that a side wins a Round from players alive, bomb and gear, learned from the Rounds in the player's own Demos.
_Avoid_: Win probability model, expected rounds

**Traced Shot**:
One bullet's path rebuilt from the Demo and compared with the enemy's hitboxes, with a verdict saying whether aim, spread or the map decided it.
_Avoid_: Hit marker, impact

**Spray**:
A qualifying burst of at least five bullets from a supported rifle, beginning while settled and associated with a visible enemy.
_Avoid_: Burst, recoil sequence

**Dashboard Summary**:
The atomic JSON projection watched by the QML dashboard, containing recent Match Reports, trends, status, and aggregated Spray data.
_Avoid_: summary.json payload, UI state

**Highlight**:
A scored tick interval containing notable enemy kills by the Match Report's player, with labels and supporting kill ticks. AWP flick labels identify candidates, not a visual quality verdict.

**Movie**:
A film of one or more Highlights of a match, drawn by CS Stats & Demos itself from the Demo. It consists of a Script and the video made of it.
_Avoid_: Clip, which the game records; edit

**Montage**:
Many Highlights from any number of matches on Songs that never stop. Each of its Clips is a Movie of its own, with a Script that can be changed by itself.
_Avoid_: Compilation, playlist

**Clip**:
One Movie inside a Montage, named after it with a number, such as `montage.3`.

**Script**:
What a Movie shows, as a list of Shots that people and agents can read and change.
_Avoid_: Project, timeline

**Shot**:
One uninterrupted piece of a Movie: ticks of a Round, a camera and a speed. In a match, a fired bullet is also a shot; say bullet there.
_Avoid_: Scene, segment

**Reel**:
A Script with everything decided, down to the tick and the camera of every frame.
_Avoid_: Render plan

**Rendering Batch**:
An explicitly started sequence of local Highlight video jobs. Rendering uses offline Steam and CS2 demo playback inside disposable filesystem, process, network and IPC namespaces; original settings are never restored from backups; analysis, refresh timers and startup never create a Rendering Batch.
