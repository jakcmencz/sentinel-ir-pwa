// Win32 reserves DOS device names even when followed by an extension.
// COM/LPT also reserve the documented ISO-8859-1 superscript digits ¹²³.
// https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file
export function windowsReservedName(segment) {
  return /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³])(?:\.|$)/i.test(segment);
}
