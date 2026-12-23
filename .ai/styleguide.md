# Engineering Standards Index

Project instructions and established code override these reusable defaults. Use
this index to find language and framework guidance that matches the project.

## How to use

- Load only the standards or skill references relevant to the touched area.
- Check `.ai/tech-stack.md` and nearby code before choosing a guide.
- Treat starter guidance as a default, not a migration mandate for existing code.
- If a reusable project convention differs from the starter, document the local
  choice here or in `.ai/tech-stack.md`.
- Keep one-off feature details in `.ai/specs/<feature>/`.

## Available stack skills

- Shared engineering standards: `.agents/skills/engineering-standards/SKILL.md`
- Python: `.agents/skills/python-engineering/SKILL.md`
- Django: `.agents/skills/django-engineering/SKILL.md`
- React: `.agents/skills/react-engineering/SKILL.md`
- TypeScript: `.agents/skills/typescript-engineering/SKILL.md`

The shared standards are included in every project kit. Language and framework
skills are installed with `./install.sh --init-project <path> --stack NAME`.
Use `./install.sh --list-stacks` to see choices. Django includes Python.

## Project design

- [Design Contract](DESIGN.md) - visual direction, reference priority, UI
  components, states, and screenshot checks.

Read the design contract for product UI work. Do not assume its presence means
the project uses React.

## Review

- Use global `code-review-swe` for generic review.
- For UI/frontend diffs, review against `.ai/DESIGN.md` and the React skill when
  it is installed.
- If project-specific review rules become repetitive, create a project-local review skill later.

## When to create project skills

Do not create project skills just because this directory exists. Add a project skill only when the project has repeated, non-obvious workflow rules that a styleguide index cannot express well.
