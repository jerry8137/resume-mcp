# resume-mcp

A Word-style one-page resume renderer, available as a stdio MCP server and a CLI. It takes structured resume data and produces a US Letter PDF plus the HTML source. Education is always the first section.

The renderer only lays out the content it receives. If the result exceeds the page limit, it does not shrink the fonts. Instead, it returns an overflow flag and saves the draft as a separate file, so the caller can cut content and render again.

## Install

Requirements: Node.js 20 or later and Poppler's `pdfinfo` (for example, the `poppler-utils` package on Linux). Arial is used if installed; otherwise Arimo or Liberation Sans is used.

```bash
git clone <repository-url>
cd resume-mcp
npm ci
npx playwright install chromium
npm test
```

The test renders the fictional example resume to `output/example.pdf`.

## MCP configuration

Add the server to your MCP client, replacing the path with the absolute path to your clone:

```json
{
  "mcpServers": {
    "resume-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/resume-mcp/server.mjs"]
    }
  }
}
```

Tools:

| Tool | Arguments | Result |
|---|---|---|
| `render_resume` | `cv` or `json_path`, `output_path`, optional `max_pages`, `section_order`, `boldAuthorName` | PDF path, HTML path, page count, overflow flag |
| `render_master` | optional `cv_path`, `output_path`, `max_pages`, `boldAuthorName` | Renders a Markdown `cv.md` as-is, with no page limit by default |
| `check_pages` | `pdf_path`, optional `max_pages` | Page count and overflow flag |

## CLI

```bash
node cli.mjs render --json test/reference-content.json --out output/example.pdf
node cli.mjs render --json resume.json --out output/resume.pdf --max-pages 1 --bold-author-name "Alex Example"
node cli.mjs master --cv cv.md --out output/master.pdf
node cli.mjs pages output/resume.pdf --max-pages 1
```

Options:

- `--max-pages 1|N|none`: page limit. `render` defaults to 1; `master` defaults to no limit. `none` disables the limit.
- `--section-order education,skills,projects,experience,publications`: order of sections for `render`. Education is always moved first.
- `--bold-author-name NAME`: author name to bold in publications. Separate multiple names with `;`. Overrides the JSON value.

Each command prints a JSON object. Exit codes: `0` success, `2` overflow, `1` error.

On overflow, the draft is written to `<name>.overflow.pdf` and the requested PDF path is left unchanged.

## JSON schema

See `test/reference-content.json` for a complete fictional example.

| Field | Type | Description |
|---|---|---|
| `contact` | object | `name`, `email`, `phone`, `linkedin`, `github`, `portfolio` (all strings). Optional `linkedin_url`, `github_url`, `portfolio_url` set separate link targets. |
| `education` | array | `org`, `location`, `title`, `year`, optional `description`. |
| `skills` | array | `category`, `items`; `items` is a string or an array of strings. |
| `projects` | array | `name`, `location`, `subtitle`, `dates`, `bullets` (array of strings). Optional `url` links the project name. |
| `experience` | array | `company`, `location`, `role`, `dates`, `bullets`, optional `context`. |
| `publications` | array | Strings, or objects with a `text` field. |
| `boldAuthorName` | string or string array | Name(s) to bold automatically in publications. Defaults to `contact.name`, including the form with any quoted or parenthesized nickname removed. Use an empty string or empty array to disable. |
| `section_order` | array | Order of `education`, `skills`, `projects`, `experience`, `publications`. |
| `sections` | object | Custom section titles, keyed by section name. |
| `publications_title` | string | Custom title for the publications section. |

Text fields support `**bold**`, `*italic*`, and `[text](https://...)`. Quoted publication titles are bold automatically. Empty sections are omitted. Content the layout cannot place is listed in the returned `warnings`.

The renderer also accepts the career-ops tailored payload: `candidate` (`name`, `email`, `phone`, `linkedin`, `github`, `portfolio`) instead of `contact`, and projects with `tech` and `description`. If `tech` ends in a date after ` | `, it is split into subtitle and dates, for example `Example Lab | 2024 – Present`.

### Markdown master CV

`master` reads a `# Name` heading followed by metadata lines such as `**Email:** alex@example.com`. Use `##` headings for Education, Skills, Projects, Work Experience, and Publications, and `### Organization — Location` for each entry. Under an entry, put a bold subtitle line, then a dates line, then `-` bullets.

## Optional career-ops integration

To use this renderer in [career-ops](https://github.com/career-ops-hq/career-ops), add a note like the following to your user-layer `modes/_custom.md`, which is preserved across updates:

```markdown
- Resume style: render tailored CVs in pdf mode and auto-pipeline with
  node /absolute/path/to/resume-mcp/cli.mjs render --json <payload.json> --out <pdf path>.
  Keep the usual title, structure, and fact checks, running the fact check on the
  generated .html file. If the command exits with code 2, cut bullets and render again.
```

Add a `publications` array to the tailored payload if you want that section.

## License

MIT
