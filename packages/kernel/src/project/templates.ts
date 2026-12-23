// SPDX-License-Identifier: AGPL-3.0-only

// What `init` writes. The active lines must equal the defaults in settings.ts; a test compares them.

export const configTemplate = (name: string): string => `# Keraia project configuration. Changes apply to new sessions.
# Addresses, URLs and names of environment variables in this file never enter the ledger or a bundle.

[project]
name = "${name}"
language = "en"

# [models.gen]
# service = "anthropic"             # from the catalogue of Keraia, which knows its address and key variable
# provider = "anthropic"            # anthropic | openai-chat | openai-responses | gemini | claude-cli | codex-cli
# model = "<model-id>"
#
# [models.audit]                    # a server of your own has no service
# provider = "openai-chat"
# base_url = "https://models.example.org/v1"
# model = "<model-id>"
# api_key_env = "EXAMPLE_API_KEY"

[roles]                             # a name from [models], or "none" to do without; Keraia asks about a missing generator
# generator = "gen"
# colleague = "other"               # another model that the generator may ask; without this line it asks nobody
# extractor = "gen"
# checker = "gen"                   # may also be "minicheck"
# auditor = "audit"                 # may also be "minicheck"; a different model family is recommended

[sources]
registries = ["openalex", "arxiv", "dblp", "crossref"]
contact_email = ""                  # enables Unpaywall and the Crossref polite pool
openalex_api_key_env = "OPENALEX_API_KEY"
s2_api_key_env = "S2_API_KEY"
library = ["library/"]
zotero = { enabled = false, collection = "" }

[tools]
shell = true                        # only where an OS sandbox is available
workspace = true
web_read = true
web_search = true                   # only with a provider chosen below

[web]
search = "none"                     # none | searxng | brave: queries leave your machine
searxng_url = ""
brave_api_key_env = "BRAVE_API_KEY"
confirm_queries = false

[human]
display_name = ""                   # shown next to your signature; default is the OS user name
`;

export const POLICY_TEMPLATE = `# What counts as verified. The release rules built into the kernel cannot be switched off here,
# only made stricter. Fractions are strings, so that every implementation reads the same value.
schema = "keraia/policy@1"

[support]
allow_abstract_support = false      # accept support by an abstract alone
max_attempts_per_line = 3
same_family_auditor = "allow_marked" # or "forbid"
minicheck = { pass_at = "0.65", fail_at = "0.35" }

[probes]
min = 10
fraction = "0.10"
min_catch_rate = "0.80"

[human]
sample_size = 30                    # a release always samples at least one claim
sign_plan = false

[release]
max_quote_chars = 300
max_quoted_chars_per_source = 2000
full_snapshot_licenses = ["CC-BY-4.0", "CC-BY-SA-4.0", "CC-BY-3.0", "CC0-1.0", "public-domain"]

[numbers]
glossary = []                       # terms with digits that are names, such as "GPT-4"
`;

export const GITIGNORE_TEMPLATE = `# Derived or temporary; the ledger and the blobs in .keraia/ are the record of the project.
.keraia/index/
.keraia/tmp/
work/.home/
work/.tmp/
`;
