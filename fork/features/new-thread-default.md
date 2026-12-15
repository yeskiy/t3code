# New threads open in No project

This feature lets a new thread start in No project (the Scratch project) instead of the last used project.

## Setting

| Property    | Value                                                                       |
| ----------- | --------------------------------------------------------------------------- |
| Storage     | Browser `localStorage`, key `t3code:fork:new-thread-default:v1`             |
| Values      | `scratch` (No project) or `lastUsed` (Last used project, the upstream path) |
| Settings UI | **Settings > Threads > New threads > New threads open in** (first row)      |

The value is a device preference. It is not saved on a server, so a project cannot override it.

## Behavior

The T3 Code button, the app start, and the new thread shortcut open a new thread in the chosen place. Shift-click on **New thread**, or the new local thread shortcut, opens a thread in the current project.

## Hook points

| File                                                           | Change                                                                               |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `apps/web/src/components/settings/ProjectDefaultsSettings.tsx` | Mount `ForkNewThreadDefaultRow` first in the New threads section of the Threads page |
| `apps/web/src/components/Sidebar.tsx`                          | No project actions for the new thread buttons                                        |
| `apps/web/src/routes/_chat.index.tsx`                          | Pick No project or the upstream landing                                              |
| `apps/web/src/shortcuts/chatRouteCommands.ts`                  | Skip the project picker when the value is No project                                 |

## Turn off

Select **Last used project** in **Settings > Threads > New threads open in**.
