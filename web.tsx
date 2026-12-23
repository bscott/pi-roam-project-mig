import { Button, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	CheckRow,
	ErrorLine,
	InputRow,
	MoveUpIcon,
	PickRow,
	pageHold,
	RowList,
	RowNote,
	SheetFrame,
	SwitchRow,
	useAction,
	useHeld,
	useMessages,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailActions } from "@earendil-works/pi-roam/v1/web/coding";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import { useLayoutEffect, useState } from "react";
import { Migrator, type Preview, type Request } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./migration.module.css";
import { migration } from "./plugin.ts";

type Selection = { workspace: WorkspaceId; name: string };

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	let open: ((row: Selection) => void) | undefined;
	self.contribute(CodingRailActions, [
		{
			id: migration.id("migrate"),
			order: 76,
			title: messages.message("title"),
			icon: MoveUpIcon,
			appliesTo: (row) =>
				row.kind === "workspace" && row.workspaceKind === Project.name && row.presence.kind === "present",
			run: async (row) => {
				// Let the rail finish dismissing its own menu/sheet first.
				setTimeout(() => open?.({ workspace: row.workspace, name: row.name }), 0);
			},
		},
	]);
	pageHold(self, function DialogHost() {
		const sheet = useSheet();
		const [selection, setSelection] = useState<Selection>();
		useLayoutEffect(() => {
			open = (row) => {
				setSelection(row);
				sheet.open("migration", { ended: () => setSelection(undefined) });
			};
			return () => {
				open = undefined;
			};
		}, [sheet]);
		return selection && sheet.isOpen("migration") ? (
			<Migration key={selection.workspace} {...selection} close={sheet.close} />
		) : null;
	});
});

function size(bytes: number) {
	const unit = Math.max(0, Math.min(4, Math.floor(Math.log2(bytes || 1) / 10)));
	return `${(bytes / 1024 ** unit).toFixed(unit ? 1 : 0)} ${["B", "KiB", "MiB", "GiB", "TiB"][unit]}`;
}

function Route({ label, machine, path }: { label: string; machine: string; path: string }) {
	return (
		<div className={styles.route}>
			<span>{label}</span>
			<div>
				<strong>{machine}</strong>
				<code>{path}</code>
			</div>
		</div>
	);
}

function Migration({ workspace, name, close }: Selection & { close: () => void }) {
	const { t } = useMessages(messages);
	const machines = useMachines(workspace);
	const defaults = useNearestDefaults(workspace);
	const hold = useHeld(Migrator, { workspace }, []);
	const remote = hold.kind === "ready" ? hold.held.plain : undefined;
	const action = useAction(remote);
	const [picked, pick] = useState<MachineId>();
	const [mode, setMode] = useState<Request["mode"]>("move");
	const [folder, setFolder] = useState<string>();
	const [copyName, setName] = useState(`${name} copy`);
	const [sessions, setSessions] = useState(true);
	const [ignored, setIgnored] = useState(false);
	const [review, setReview] = useState<{ request: Request; plan: Preview }>();
	const [agreed, agree] = useState(false);
	const [done, finish] = useState(false);
	const here = defaults.kind === "ready" ? defaults.defaults?.location : undefined;
	const source = here?.kind === "folder" ? here.location : undefined;
	const rows = machines.kind === "ready" ? machines.rows : [];
	const label = (id: MachineId) => rows.find((m) => m.machine === id)?.name ?? id;
	const usable = rows.filter((m) => m.machine !== source?.machine && m.access === "use" && m.agentsWork);
	const target = picked === undefined ? usable[0] : usable.find((m) => m.machine === picked);
	const path = folder ?? `~/${source?.folder.split("/").at(-1) ?? ""}`;
	const preview = async () => {
		if (!remote || !target) return;
		const request: Request = {
			machine: target.machine,
			folder: path,
			mode,
			sessions: mode !== "copy" && sessions,
			ignored: mode !== "rebind" && ignored,
			name: mode === "copy" ? copyName : "",
		};
		const answer = await action.run((ctx) => remote.preview(request, ctx));
		if (answer.kind === "done") {
			agree(false);
			setReview({ request, plan: answer.value });
		}
	};
	const apply = async () => {
		if (!remote || !review || !agreed) return;
		const answer = await action.run((ctx) =>
			remote.apply({ request: review.request, token: review.plan.token }, ctx),
		);
		if (answer.kind === "done") finish(true);
		else if (answer.kind === "failed") setReview(undefined);
	};
	const problem = [hold, machines, defaults].find((x) => x.kind === "failed");
	const result = review?.plan;
	return (
		<SheetFrame
			title={t("heading", name)}
			onClose={() => {
				if (!action.pending) close();
			}}
		>
			<Stack align="stretch" gap="medium">
				{done ? (
					<>
						<Text role="status">{t("complete")}</Text>
						<Button onClick={close}>{t("close")}</Button>
					</>
				) : action.pending ? (
					<Text role="status">{review ? t("running") : t("scanning")}</Text>
				) : problem?.kind === "failed" ? (
					<ErrorLine text={problem.error} />
				) : hold.kind === "unavailable" || machines.kind === "unavailable" ? (
					<ErrorLine text={t("denied")} />
				) : !remote || machines.kind === "loading" || defaults.kind === "loading" ? (
					<Text>{t("loading")}</Text>
				) : !source ? (
					<Text>{t("noFolder")}</Text>
				) : review && result ? (
					<>
						<Route label={t("from")} machine={label(result.source)} path={result.from} />
						<Route label={t("to")} machine={label(review.request.machine)} path={result.to} />
						{mode !== "rebind" ? (
							<Text>{t("summary", result.files, size(result.bytes), result.excluded)}</Text>
						) : (
							<Text>{t("rebindHint")}</Text>
						)}
						{mode !== "copy" ? (
							<div>
								<Text>{t("switched", result.sessions.length, result.skipped)}</Text>
								<div className={styles.names}>{result.sessions.join(" · ")}</div>
							</div>
						) : (
							<Text>{copyName}</Text>
						)}
						{result.git ? <RowNote>{t("git")}</RowNote> : null}
						<RowNote>{t("caution")}</RowNote>
						<RowList>
							<CheckRow checked={agreed} onChange={agree} label={mode === "rebind" ? t("check") : t("trust")} />
						</RowList>
						<Stack direction="row" gap="small">
							<Button hierarchy="secondary" onClick={() => setReview(undefined)}>
								{t("back")}
							</Button>
							<Button disabled={!agreed} onClick={apply}>
								{t(mode)}
							</Button>
						</Stack>
					</>
				) : (
					<>
						<Route label={t("from")} machine={label(source.machine)} path={source.folder} />
						{usable.length === 0 ? (
							<Text>{t("noMachine")}</Text>
						) : (
							<>
								<RowList>
									<PickRow
										label={t("method")}
										description={t(
											mode === "copy" ? "copyHint" : mode === "move" ? "moveHint" : "rebindHint",
										)}
										value={mode}
										options={(["move", "copy", "rebind"] as const).map((value) => ({
											value,
											label: t(value),
										}))}
										onPick={setMode}
									/>
									{mode === "copy" ? <InputRow label={t("name")} value={copyName} onChange={setName} /> : null}
									<PickRow
										label={t("machine")}
										options={usable.map((m) => ({ value: m.machine, label: m.name }))}
										value={target?.machine ?? ("" as MachineId)}
										onPick={pick}
									/>
									<InputRow
										label={t("folder")}
										description={t("pathHint")}
										value={path}
										onChange={setFolder}
									/>
								</RowList>
								<RowList>
									{mode !== "copy" ? (
										<SwitchRow
											label={t("sessions")}
											checked={sessions}
											description={t("sessionHint")}
											onChange={setSessions}
										/>
									) : null}
									{mode !== "rebind" ? (
										<SwitchRow
											label={t("ignored")}
											checked={ignored}
											description={t("ignoreHint")}
											onChange={setIgnored}
										/>
									) : null}
								</RowList>
								<Button
									disabled={!target || !path.trim() || (mode === "copy" && !copyName.trim())}
									onClick={preview}
								>
									{t("preview")}
								</Button>
							</>
						)}
					</>
				)}
				{action.error ? (
					<>
						<ErrorLine text={action.error} />
						<RowNote>{t("failureHint")}</RowNote>
					</>
				) : null}
			</Stack>
		</SheetFrame>
	);
}
