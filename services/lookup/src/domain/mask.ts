/** "Asha Rao" becomes "A*** R**": first letter of every word, the rest hidden. */
export function maskName(name: string): string {
  return name
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .map((word) => {
      const chars = Array.from(word);
      return `${chars[0] ?? ""}${"*".repeat(Math.max(chars.length - 1, 0))}`;
    })
    .join(" ");
}

/** Only the last four digits stay visible. */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  const tail = digits.slice(-4);
  return `${"X".repeat(Math.max(digits.length - tail.length, 0))}${tail}`;
}
