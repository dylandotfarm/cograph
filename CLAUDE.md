# Notes for agents in the cograph code

This file is for agents that change the cograph code. `templates/CLAUDE.md` is a different file: cograph puts it in each motion-graphics project.

## Structure

- Keep each function to 80 lines or less. The length includes the functions inside it. `npm run check:code` measures it, and CI runs it.
- Do not put a new feature inside a large `mount*` or `start*` function. Write it as a function at the top level of a module, and call it.
- To give many handlers the same state, put the state in one object and give the object to each handler. Do not use one closure for all of them.
- When a file is more than about 500 lines, put the next feature in a new module.

## Types

- Do not use `any`. Give the data a type, or use `unknown` and narrow it. `npm run check:code` finds each `any`. When a library gives `any`, put the value into a typed variable at once.

## Tests

- Add a test for each change in behavior. The tests are in `test/`. Run `npm test` before you commit.
