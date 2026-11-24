export declare function knownLocales(list: readonly string[]): void;
export declare function langChoices(): { cur: string; list: [string, string][]; auto: string };
export declare function chooseLang(value: string): void;
export declare function langSelect(cls?: string): string;
export declare function bindLang(root: ParentNode): void;
