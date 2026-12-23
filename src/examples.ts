export interface CodeExample {
  id: string;
  title: string;
  fileName: string;
  source: string;
}

export const examples: CodeExample[] = [
  { id: "js-basic", title: "JavaScript · simple function", fileName: "hello.js", source: [
    "function greet(name) {", '  return "Hello, " + name;', "}", "", 'console.log(greet("world"));'
  ].join("\\n") },
  { id: "js-process", title: "JavaScript · process execution", fileName: "task.js", source: [
    'const { exec } = require("child_process");', "", "function run(userInput) {", '  exec("convert " + userInput);', "}", "", "module.exports = { run };"
  ].join("\\n") },
  { id: "ts-route", title: "TypeScript · HTTP route", fileName: "server.ts", source: [
    'import { exec } from "child_process";', "type Request = { file: string };", "", "export function convert(request: Request) {", '  exec("convert " + request.file);', "}"
  ].join("\n") },
  { id: "tsx-component", title: "TSX · React component", fileName: "Profile.tsx", source: [
    "type Props = { userId: string };", "", "export function Profile({ userId }: Props) {", '  const load = () => fetch("/api/users/" + userId);', "  return <button onClick={load}>Load profile</button>;", "}"
  ].join("\n") },
  { id: "python-pickle", title: "Python · unsafe deserialization", fileName: "upload.py", source: [
    "import pickle", "import subprocess", "", "def handle_upload(blob):", "    item = pickle.loads(blob)", '    subprocess.run(["convert", item.path])', '    return {"ok": True}'
  ].join("\n") },
  { id: "rust-command", title: "Rust · shell command", fileName: "main.rs", source: [
    "use std::process::Command;", "", "fn run(input: &str) {", '    Command::new("sh")', '        .arg("-c")', "        .arg(input)", "        .status()", '        .expect("command failed");', "}"
  ].join("\n") },
  { id: "harmless", title: "TypeScript · simple calculation", fileName: "math.ts", source: [
    "export function average(values: number[]): number {", "  if (values.length === 0) return 0;", "  return values.reduce((sum, value) => sum + value, 0) / values.length;", "}"
  ].join("\n") }
];
