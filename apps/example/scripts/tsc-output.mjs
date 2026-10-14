// Sorts `tsc --noEmit` output into the example's own errors, errors in library source (not this app's to
// fix), and errors with no file location (a bad tsconfig). `ran` is false when nothing recognisable came
// out, which for a failed run means tsc never typechecked anything.
export function classifyTsc(output) {
  const errors = output.split("\n").filter((line) => /error TS\d+/.test(line));
  const located = (line) => /^\S.*\(\d+,\d+\): error TS/.test(line);
  const own = errors.filter((line) => /^src\//.test(line));
  const foreign = errors.filter((line) => located(line) && !/^src\//.test(line)).length;
  const unlocated = errors.filter((line) => !located(line));
  return { own, foreign, unlocated, ran: errors.length > 0 };
}
