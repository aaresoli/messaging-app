export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Says why a file cannot be sent, or null when it can. */
export const imageProblem = (file: File): string | null => {
  if (!file.type.startsWith("image/")) {
    return `"${file.name}" is not an image. Only images can be sent.`;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    const megabytes = Math.ceil((file.size / 1024 / 1024) * 10) / 10;
    return `"${file.name}" is ${megabytes} MB. Images can be up to 5 MB.`;
  }
  return null;
};

/** Spreadsheets and documents copy a picture along with their text. The text is what was meant. */
export const pastedFiles = (data: DataTransfer | null): File[] => {
  const files = Array.from(data?.files ?? []);
  const text = data?.getData("text/plain").trim() ?? "";
  return !text || files.some((file) => file.name === text) ? files : [];
};
