// The real CodeMirror state, to run the editor's transaction filter itself
// (the shared mock has no mapPos and cannot apply a filter). Loaded by path,
// as the module name maps to the mock.
jest.mock("@codemirror/state", () => {
	const path = require("path");
	const fs = require("fs");
	const dir = fs.realpathSync(
		path.join(__dirname, "../../node_modules/@codemirror/state"),
	);
	return jest.requireActual(path.join(dir, "dist/index.cjs"));
});

import { EditorState } from "@codemirror/state";
import {
	autoDateManagerExtension,
	determineDateOperations,
	getStatusType,
} from "../editor-extensions/date-time/date-manager";
import type TaskProgressBarPlugin from "../index";
import {
	NOW,
	SCENARIOS,
	userAutoDateManager,
	userTaskStatuses,
} from "./status-date-scenarios";

// null for settings without autoDateManager
function makePlugin(
	overrides: Record<string, unknown> = {},
	autoDateManager: Record<string, unknown> | null = userAutoDateManager,
) {
	return {
		settings: {
			preferMetadataFormat: "tasks",
			taskStatuses: userTaskStatuses,
			autoDateManager: autoDateManager ?? undefined,
			...overrides,
		},
	} as unknown as TaskProgressBarPlugin;
}

describe("getStatusType", () => {
	const plugin = makePlugin();

	it("goes by the categories of the settings", () => {
		expect(getStatusType("x", plugin)).toBe("completed");
		expect(getStatusType("d", plugin)).toBe("inProgress");
		expect(getStatusType("-", plugin)).toBe("abandoned");
		expect(getStatusType(">", plugin)).toBe("planned");
		expect(getStatusType("D", plugin)).toBe("notStarted");
		expect(getStatusType("a", plugin)).toBe("archived");
		expect(getStatusType("Z", plugin)).toBe("unknown");
	});

	it("does not fail on settings with a category missing", () => {
		const partial = makePlugin({ taskStatuses: { completed: "x" } });
		expect(getStatusType("x", partial)).toBe("completed");
		expect(getStatusType("/", partial)).toBe("inProgress");
	});
});

describe("determineDateOperations", () => {
	const plugin = makePlugin();

	it("takes the old date off first, then adds the new one", () => {
		expect(
			determineDateOperations("/", "x", plugin, "- [x] 任务 🛫 2026-10-01"),
		).toEqual([
			{ type: "remove", dateType: "start" },
			{ type: "add", dateType: "completed", format: "YYYY-MM-DD" },
		]);
		expect(
			determineDateOperations("x", "/", plugin, "- [/] 任务 ✅ 2026-10-01"),
		).toEqual([
			{ type: "remove", dateType: "completed" },
			{ type: "add", dateType: "start", format: "YYYY-MM-DD" },
		]);
		expect(
			determineDateOperations("-", "x", plugin, "- [x] 任务 ❌ 2026-10-01"),
		).toEqual([
			{ type: "remove", dateType: "cancelled" },
			{ type: "add", dateType: "completed", format: "YYYY-MM-DD" },
		]);
	});

	it("adds the date of the new status to a line without dates", () => {
		expect(determineDateOperations(" ", "/", plugin, "- [/] 任务")).toEqual([
			{ type: "add", dateType: "start", format: "YYYY-MM-DD" },
		]);
		expect(determineDateOperations(" ", "-", plugin, "- [-] 任务")).toEqual([
			{ type: "add", dateType: "cancelled", format: "YYYY-MM-DD" },
		]);
	});

	it("uses the format of the date in the settings", () => {
		const withTime = makePlugin(
			{},
			{ ...userAutoDateManager, completedDateFormat: "YYYY-MM-DD HH:mm" },
		);
		expect(determineDateOperations(" ", "x", withTime, "- [x] 任务")).toEqual([
			{ type: "add", dateType: "completed", format: "YYYY-MM-DD HH:mm" },
		]);
		const noFormat = makePlugin({}, { ...userAutoDateManager, startDateFormat: "" });
		expect(determineDateOperations(" ", "/", noFormat, "- [/] 任务")).toEqual([
			{ type: "add", dateType: "start", format: "YYYY-MM-DD" },
		]);
	});

	it("does not add a date that is there, in any format", () => {
		expect(
			determineDateOperations(" ", "x", plugin, "- [x] 任务 ✅ 2026-10-01"),
		).toEqual([]);
		expect(
			determineDateOperations(" ", "/", plugin, "- [/] 任务 [start:: 2026-10-01]"),
		).toEqual([]);
		expect(
			determineDateOperations(" ", "-", plugin, "- [-] 任务 ❌ 2026-10-01"),
		).toEqual([]);
	});

	it("takes all other dates off a line when it goes to planned or not started", () => {
		expect(
			determineDateOperations(
				"/",
				" ",
				plugin,
				"- [ ] 任务 🛫 2026-10-01 ✅ 2026-10-02 ❌ 2026-10-03",
			),
		).toEqual([
			{ type: "remove", dateType: "completed" },
			{ type: "remove", dateType: "cancelled" },
			{ type: "remove", dateType: "start" },
		]);
	});

	it("leaves the dates for archived and for unknown marks", () => {
		const line = "- [a] 任务 ✅ 2026-10-01";
		expect(determineDateOperations("x", "a", plugin, line)).toEqual([]);
		expect(determineDateOperations("x", "Z", plugin, line)).toEqual([]);
	});

	it("does nothing inside a category", () => {
		expect(
			determineDateOperations("x", "X", plugin, "- [X] 任务 ✅ 2026-10-01"),
		).toEqual([]);
		expect(
			determineDateOperations("/", "d", plugin, "- [d] 任务 🛫 2026-10-01"),
		).toEqual([]);
	});

	it("honours the manage switches", () => {
		const noComplete = makePlugin(
			{},
			{ ...userAutoDateManager, manageCompletedDate: false },
		);
		expect(
			determineDateOperations("/", "x", noComplete, "- [x] 任务 🛫 2026-10-01"),
		).toEqual([{ type: "remove", dateType: "start" }]);
		expect(
			determineDateOperations("x", "/", noComplete, "- [/] 任务 ✅ 2026-10-01"),
		).toEqual([{ type: "add", dateType: "start", format: "YYYY-MM-DD" }]);
	});

	it("does nothing without autoDateManager in the settings", () => {
		expect(
			determineDateOperations("/", "x", makePlugin({}, null), "- [x] 任务"),
		).toEqual([]);
	});
});

describe("the editor changes the dates with the status", () => {
	beforeAll(() => {
		// Only the date; the rest of the timers stay real
		jest.useFakeTimers({
			now: NOW,
			doNotFake: [
				"nextTick",
				"setImmediate",
				"setTimeout",
				"clearTimeout",
				"setInterval",
				"clearInterval",
				"queueMicrotask",
				"performance",
			],
		});
	});

	afterAll(() => {
		jest.useRealTimers();
	});

	// Types the mark into the checkbox, as a click on it does
	function setMark(plugin: TaskProgressBarPlugin, line: string, mark: string) {
		const state = EditorState.create({
			doc: line,
			extensions: [autoDateManagerExtension({} as any, plugin)],
		});
		const at = line.indexOf("[") + 1;
		const tr = state.update({ changes: { from: at, to: at + 1, insert: mark } });
		return tr.newDoc.toString();
	}

	for (const { name, before, mark, after } of SCENARIOS) {
		it(name, () => {
			expect(setMark(makePlugin(), before, mark)).toBe(after);
		});
	}

	it("does nothing when auto date management is off", () => {
		const off = makePlugin(
			{},
			{ ...userAutoDateManager, enabled: false },
		);
		expect(setMark(off, "- [ ] 任务", "x")).toBe("- [x] 任务");
	});

	it("takes off a Dataview start date", () => {
		const dataview = makePlugin({ preferMetadataFormat: "dataview" });
		expect(setMark(dataview, "- [/] 任务 [start:: 2026-10-01]", "x")).toBe(
			"- [x] 任务 [completion::2026-10-15]",
		);
		expect(setMark(dataview, "- [/] 任务 [start:: 2026-10-01]", " ")).toBe(
			"- [ ] 任务",
		);
	});
});
