/**
 * Текст подтверждения остановки или рестарта сервера: что случится и сколько
 * игроков это заденет. Оба действия обрывают матч, поэтому оператор видит
 * число игроков до нажатия, а не после.
 *
 * @param serverName Название сервера.
 * @param action Подтверждаемое действие.
 * @param players Игроки на сервере сейчас; `null`, если число неизвестно.
 */
export function lifecycleConfirmBody(
  serverName: string,
  action: 'stop' | 'restart',
  players: number | null,
): string {
  const effect = action === 'restart' ? 'будет перезапущен' : 'будет остановлен';
  const audience =
    players === null
      ? 'Число игроков на сервере неизвестно.'
      : players === 0
        ? 'Сейчас на сервере никого нет.'
        : `Сейчас на сервере игроков: ${players} — их отключит от матча.`;
  return `Сервер «${serverName}» ${effect}. ${audience}`;
}
