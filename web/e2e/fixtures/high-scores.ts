const Scores = Array.from({ length: 24 }, (_, I) => {
  switch(I) {
    case 0: return [9876, 'Ada, defeated the dark knight'] as const;
    case 1: return [8700, 'Bram "Bad Luck", lost in <Attnam>'] as const;
    case 2: return [8700, 'Cora, found the wizard\\s wand'] as const;
    default: return [8000 - I * 110, `Adventurer ${I + 1}, succumbed in the dungeon`] as const;
  }
});

export const Entries = Scores.map(([Score, Entry], I) =>
  `${String(I + 1).padEnd(5)}${String(Score).padEnd(8)}${Entry}`);

export function ScoreFile(Version = 129): Uint8Array {
  const LastAdd = 1;
  const Count = Scores.length;
  const Names = Scores.map(([, Entry]) => Buffer.from(Entry));
  const BufferSize = 2 + 4 * 8 + Count * 24
    + Names.reduce((Size, Name) => Size + 2 + Name.length, 0) + 4 + 8;
  const File = Buffer.alloc(BufferSize);
  let Offset = File.writeUInt16LE(Version);
  const Long = (Value: number) => { Offset = File.writeBigUInt64LE(BigInt(Value), Offset); };
  // IVAN writes vector lengths and long values as eight bytes on both targets.
  Long(Count);
  for(const [Score] of Scores)
    Long(Score);
  Long(Count);
  for(const Name of Names) {
    Offset = File.writeUInt16LE(Name.length, Offset);
    Offset += Name.copy(File, Offset);
  }
  Long(Count);
  Scores.forEach(() => Long(0));
  Long(Count);
  Scores.forEach((_, I) => Long(I));
  Offset = File.writeInt32LE(LastAdd, Offset);
  Long(Scores.reduce((Sum, [Score], I) => Sum + Score + (Names[I]?.at(-1) ?? 0) + I,
    Version + LastAdd));
  return File;
}
