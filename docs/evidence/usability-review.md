# Usability review for 1.0.0

On 2026-12-23 the author, an AI model, went through the workbench of 0.9.1 as three people: someone who sees FORGE for
the first time, a developer who wants an AI application quickly, and an experienced developer who maintains
one. No real users took part.

| Who | Found | Now |
| --- | --- | --- |
| First visit | Nothing said what FORGE is or what to do. The page opened with “No projects yet” or a count | The overview says what FORGE does and offers four actions. An introduction of four sentences appears once, and again on request |
| First visit | “Agent harness” and “Minimal service” mean nothing to a newcomer | AI agent, Local AI assistant, Backend service, each with its purpose, needs and limits |
| First visit | It was not visible that the blocks of the drawing can be clicked. “Apart” and “Together” were unclear | Pointing at a block explains it and shows its connections. There is a hint, a legend, and “Exploded view” and “Assembled view” |
| Quick start | One dense form for blueprint, parts, name and folder. Parts were bare names. Name errors came late | Four steps. Every part says what it does and what it brings along. The name is checked while typing |
| Quick start | After creating, it was unclear how to start the application | The last step lists the commands in order, and leads to the project, its files and doctor |
| Quick start | The page title did not change when the installation ended. Found by walking through it | It does, and a test follows a real installation |
| Maintaining | “Inspect”, “Doctor” and “Release” were bare words. The latest result of doctor was not visible in the list | The same five actions everywhere, and the latest result with its time, or “not run” |
| Maintaining | A folder that had moved was only “gone”. “Forget” sounded like deleting | It says what to do. “Remove from workbench” says that the files stay |
| Maintaining | Doctor listed names and messages without their meaning. “Advice” was vague | Every check says what it looks at. Failures and warnings come first, with a reason and a remedy |
| Maintaining | Operations showed raw event names, states and JSON | Plain words first, technical details on request |
| Everyone | “Go to ⌘K” was easy to miss, and the capability panel showed files and packages before the purpose | It is called Search. Purpose first, technical details folded |

Creating an application from the first page to installed packages takes four or five clicks and the name.

The tests check every page with axe from 1920 down to 320 pixels, the main paths with the keyboard alone, and reduced
motion.
