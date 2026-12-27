import { describe, expect, it } from "vitest";
import {
	addLine,
	formatTenths,
	type Line,
	MIN_LENGTH,
	moveLine,
	putLine,
	removeLine,
	resizeLine,
	startLineAt,
	withoutEmpty,
} from "../app/lib/caption-lines";

const line = (key: number, start: number, end: number, text = `line ${key}`): Line => ({
	key,
	start,
	end,
	text,
});
const LINES = [line(1, 0, 2.12), line(2, 2.44, 6.48), line(3, 6.76, 9.78), line(4, 14, 16)];
const END = 20.2;
const times = (lines: Line[] | null) => lines?.map((l) => [l.key, l.start, l.end]);
const only = (lines: Line[] | null, key: number) => {
	const l = lines?.find((x) => x.key === key);
	return l && [l.start, l.end];
};

describe("where caption lines go", () => {
	it("a new line starts where the video is, and the line there makes room", () => {
		expect(times(addLine(LINES, 5, 9, END))?.slice(1, 3)).toEqual([
			[2, 2.44, 5],
			[9, 5, 6.48],
		]);
		// In free time: three seconds, or up to the next line.
		expect(only(addLine(LINES, 10, 9, END), 9)).toEqual([10, 13]);
		expect(only(addLine(LINES, 12.5, 9, END), 9)).toEqual([12.5, 14]);
		expect(times(addLine([], 0, 9, END))).toEqual([[9, 0, 3]]);
	});

	it("a new line where another starts shares its time, instead of failing", () => {
		expect(times(addLine(LINES, 0, 9, END))?.slice(0, 2)).toEqual([
			[1, 0, 1.1],
			[9, 1.1, 2.12],
		]);
	});

	it("there's no new line without room for it", () => {
		expect(addLine(LINES, END, 9, END)).toBeNull();
		// Too short to share: it goes after that line.
		expect(only(addLine([line(1, 0, 0.4)], 0.1, 9, END), 9)).toEqual([0.4, 3.4]);
	});

	it("moving and stretching stop at the lines around it", () => {
		expect(only(moveLine(LINES, 4, 17, END), 4)).toEqual([17, 19]);
		expect(only(moveLine(LINES, 4, 99, END), 4)).toEqual([END - 2, END]);
		expect(only(moveLine(LINES, 4, 1, END), 4)).toEqual([9.78, 11.78]);
		expect(only(resizeLine(LINES, 2, "end", 9, END), 2)).toEqual([2.44, 6.76]);
		expect(only(resizeLine(LINES, 2, "start", 0, END), 2)).toEqual([2.12, 6.48]);
		expect(only(resizeLine(LINES, 2, "end", 0, END), 2)).toEqual([2.44, 2.44 + MIN_LENGTH]);
		// The others keep their exact times.
		expect(moveLine(LINES, 4, 17, END).slice(0, 3)).toEqual(LINES.slice(0, 3));
	});

	it("lines that overlap in a file can still be moved, and removing one changes no other", () => {
		const both = [line(1, 0, 5), line(2, 3, 6)];
		expect(only(moveLine(both, 2, 4, END), 2)).toEqual([4, 7]);
		expect(only(moveLine(both, 2, 1, END), 2)).toEqual([3, 6]);
		expect(putLine(removeLine(both, 2), both[1]!)).toEqual(both);
	});

	it("a typed start can be anywhere, except where another line starts", () => {
		expect(times(startLineAt(LINES, 1, 11, END))?.slice(2)).toEqual([
			[1, 11, 13.12],
			[4, 14, 16],
		]);
		expect(only(startLineAt(LINES, 4, 15, END), 4)).toEqual([15, 16]);
		// Its end stays, and the line it now starts on makes room.
		expect(only(startLineAt(LINES, 4, 8, END), 4)).toEqual([8, 16]);
		expect(only(startLineAt(LINES, 4, 8, END), 3)).toEqual([6.76, 8]);
		// Past another line it keeps its length.
		expect(only(startLineAt(LINES, 4, 6, END), 4)).toEqual([6, 6.76]);
		expect(startLineAt(LINES, 4, 6.8, END)).toBeNull();
		expect(startLineAt(LINES, 4, 25, END)).toBeNull();
	});

	it("a line gets its time back when the new one on it moves, goes or stays empty", () => {
		const added = addLine(LINES, 5, 9, END)!;
		expect(only(removeLine(added, 9), 2)).toEqual([2.44, 6.48]);
		expect(times(withoutEmpty(added))).toEqual(times(LINES));
		expect(only(startLineAt(added, 9, 10, END), 2)).toEqual([2.44, 6.48]);
		const shorter = resizeLine(added, 9, "start", 6, END);
		expect(only(shorter, 2)).toEqual([2.44, 6]);
		expect(only(removeLine(shorter, 9), 2)).toEqual([2.44, 6.48]);
		// Not when that line was changed since.
		const changed = resizeLine(added, 2, "end", 4, END);
		expect(only(removeLine(changed, 9), 2)).toEqual([2.44, 4]);
		expect(only(moveLine(changed, 9, 5.5, END), 2)).toEqual([2.44, 4]);
	});

	it("undo puts a line back where it was", () => {
		const added = addLine(LINES, 5, 9, END)!;
		const gone = added.find((l) => l.key === 9)!;
		expect(times(putLine(removeLine(added, 9), gone))).toEqual(times(added));
	});

	it("shows times to a tenth of a second", () => {
		expect([0, 5.24, 59.97, 754.3, 3661].map(formatTenths)).toEqual([
			"0:00.0",
			"0:05.2",
			"1:00.0",
			"12:34.3",
			"1:01:01.0",
		]);
	});
});
