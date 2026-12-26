// What a write of the kept cost value should land as. The engine raises one to
// bring back the value of a rewound-to point; the money stays spent, so while
// this process counts (`isLive`) what stands is handed back. A resume's comes
// before the count begins, and lands as it is.
export const landing = <T>(write: { value: T; previous?: T }, by: string, isLive: boolean): T =>
  by === 'engine' && isLive && write.previous !== undefined ? write.previous : write.value
