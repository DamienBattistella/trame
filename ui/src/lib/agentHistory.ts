type CompletedTurn = {
  question: string;
  answer: string;
  calendarState?: { status: string; message?: string };
};

export function agentHistory(turns: CompletedTurn[]) {
  return turns.slice(-4).map(({ question, answer, calendarState }) => {
    const confirmation = calendarState?.status === "done" && calendarState.message;
    const prefix = confirmation ? `${confirmation.slice(0, 500)}\n` : "";
    return { question, answer: prefix + answer.slice(0, 2000 - prefix.length) };
  });
}
