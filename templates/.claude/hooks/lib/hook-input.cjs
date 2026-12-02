#!/usr/bin/env node
// Claude Code sends hook input as JSON on stdin and reads messages as JSON from stdout.
//   hook-input.cjs get <field>   print a tool_input field (`text`: everything being written)
//   hook-input.cjs say           wrap the plain-text message on stdin, for event $HOOK_EVENT
const { readFileSync } = require('node:fs');

const stdin = readFileSync(0, 'utf8');

function textOf(input) {
  const edits = Array.isArray(input.edits) ? input.edits.map((edit) => edit && edit.new_string) : [];
  return [input.content, input.new_string, input.new_source, ...edits].filter((part) => typeof part === 'string').join('\n');
}

function get(field) {
  let input;
  try {
    input = JSON.parse(stdin).tool_input;
  } catch {
    return '';
  }
  if (!input || typeof input !== 'object') return '';
  const value = field === 'text' ? textOf(input) : input[field];
  return typeof value === 'string' ? value : '';
}

function say() {
  const message = stdin.trim();
  if (!message) return '';
  const event = process.env.HOOK_EVENT;
  return JSON.stringify({
    systemMessage: message,
    // Only PostToolUse feeds a message back to Claude; before a tool runs it is shown to the user.
    ...(event === 'PostToolUse' ? { hookSpecificOutput: { hookEventName: event, additionalContext: message } } : {}),
  });
}

process.stdout.write(process.argv[2] === 'say' ? say() : get(process.argv[3]));
