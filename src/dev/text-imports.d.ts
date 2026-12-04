/** A stylesheet imported by a dev module arrives as its text (server.ts compileDevModule loads .css as text). */
declare module "*.css" {
  const text: string;
  export default text;
}
