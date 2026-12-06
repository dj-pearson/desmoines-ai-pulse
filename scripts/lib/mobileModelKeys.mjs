/**
 * The JSON keys a mobile model decodes (AND-AUDIT-047 AC4).
 *
 * check-mobile-schema-usage.mjs compared table names and explicit select()
 * lists, so a model that decoded a column the table does not have passed: a
 * `.select("*")` names nothing, and an optional property for a missing key
 * decodes to null on both platforms. That is how Android's Restaurant read
 * restaurants.business_hours (a business_profiles column) and its Open now
 * filter emptied every list without an error anywhere.
 *
 * Two readers, one per platform, both pure text so the check stays offline:
 *
 *   kotlinModelKeys(source, 'Restaurant')  primary-constructor parameters of
 *       `data class Restaurant(`, each keyed by @SerialName("...") when present
 *       and by the parameter name otherwise. kotlinx.serialization uses the
 *       property name verbatim (the app's Json sets no naming strategy), so an
 *       un-annotated `val description` is the key "description".
 *
 *   swiftCodingKeys(source, 'Restaurant')  the cases of the first
 *       `enum CodingKeys` inside `struct Restaurant`, each keyed by its raw
 *       string when it has one and by the case name otherwise. A struct with
 *       no CodingKeys returns null: the synthesized keys are the stored
 *       property names, which this reader does not try to work out.
 *
 * Both return null rather than [] when the type is not found, so a renamed
 * model fails the caller loudly instead of checking zero keys and passing.
 */

/**
 * Drop comments so a paren or quote inside one cannot skew depth counting.
 * String-aware, because the first version was a regex and cut
 * `"https://..."` at the `//`, leaving an unclosed quote that swallowed the
 * rest of Restaurant.swift.
 */
export function stripComments(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\' && i + 1 < text.length) out += text[++i];
      else if (c === '"' || c === '\n') inString = false;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      // Keep newlines so line numbers survive.
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop - 1;
      continue;
    }
    if (c === '"') inString = true;
    out += c;
  }
  return out;
}

/**
 * Text between the bracket at `open` and its matching close, or null. With
 * `bracesOnly`, only { } count: a Swift body holds `a > b` comparisons that
 * would otherwise read as generic brackets.
 */
function balanced(text, open, bracesOnly = false) {
  const opens = bracesOnly ? '{' : '(<[{';
  const closes = bracesOnly ? '}' : ')>]}';
  let depth = 0;
  let inString = false;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (opens.includes(c)) depth++;
    else if (closes.includes(c)) {
      // `->` in a function type is not a closing angle bracket.
      if (c === '>' && text[i - 1] === '-') continue;
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

/** Split on commas at depth 0 (outside (), <>, [], {} and strings). */
function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let inString = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if ('(<[{'.includes(c)) depth++;
    else if (')>]}'.includes(c) && !(c === '>' && text[i - 1] === '-')) depth--;
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

/**
 * @param {string} source Kotlin file text
 * @param {string} className
 * @returns {string[] | null}
 */
export function kotlinModelKeys(source, className) {
  const text = stripComments(source);
  const head = new RegExp(`\\bdata\\s+class\\s+${className}\\s*\\(`).exec(text);
  if (!head) return null;
  const params = balanced(text, head.index + head[0].length - 1);
  if (params === null) return null;
  const keys = [];
  for (const param of splitTopLevel(params)) {
    // @Transient is not serialized, so it is not a key.
    if (/@Transient\b/.test(param)) continue;
    const name = /\b(?:val|var)\s+`?([A-Za-z_][A-Za-z0-9_]*)`?\s*:/.exec(param);
    if (!name) continue;
    const serial = /@SerialName\(\s*"([^"]+)"\s*\)/.exec(param);
    keys.push(serial ? serial[1] : name[1]);
  }
  return keys;
}

/**
 * @param {string} source Swift file text
 * @param {string} typeName
 * @returns {string[] | null}
 */
export function swiftCodingKeys(source, typeName) {
  const text = stripComments(source);
  const head = new RegExp(`\\bstruct\\s+${typeName}\\b[^{]*\\{`).exec(text);
  if (!head) return null;
  const body = balanced(text, head.index + head[0].length - 1, true);
  if (body === null) return null;
  // Only the struct's own CodingKeys: a nested struct's enum sits deeper.
  let depth = 0;
  let found = -1;
  const enumHead = /\benum\s+CodingKeys\b[^{]*\{/g;
  let inString = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"' || c === '\n') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (depth === 0 && c === 'e') {
      enumHead.lastIndex = i;
      const m = enumHead.exec(body);
      if (m && m.index === i) {
        found = i + m[0].length - 1;
        break;
      }
    }
  }
  if (found === -1) return null;
  const cases = balanced(body, found, true);
  if (cases === null) return null;
  const keys = [];
  for (const line of cases.split('\n')) {
    const m = /^\s*case\s+(.+)$/.exec(line);
    if (!m) continue;
    for (const item of m[1].split(',')) {
      const entry = /^\s*`?([A-Za-z_][A-Za-z0-9_]*)`?\s*(?:=\s*"([^"]*)")?\s*$/.exec(item);
      if (entry) keys.push(entry[2] ?? entry[1]);
    }
  }
  return keys;
}

/**
 * "table.column" for every `ALTER TABLE <table> ... ADD COLUMN <column>` in a
 * migration. The check uses it to tell a key the snapshot has not caught up
 * with (restaurants.hours_json, added by 20260919000009 after the snapshot was
 * taken) from a key no migration ever created (events.description). The first
 * is unverified, not wrong; the second is a phantom.
 *
 * A migration in the repo is not proof it reached production (WEB-QA-017), so
 * the caller reports these as unverified rather than calling them columns.
 *
 * @param {string} sql
 * @returns {string[]}
 */
export function migrationAddedColumns(sql) {
  const text = sql.replace(/--[^\n]*/g, ' ');
  const out = [];
  for (const statement of text.split(';')) {
    const table = /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?/i.exec(statement);
    if (!table) continue;
    const add = /\bADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-z_][a-z0-9_]*)"?/gi;
    for (const m of statement.matchAll(add)) out.push(`${table[1].toLowerCase()}.${m[1].toLowerCase()}`);
  }
  return out;
}
