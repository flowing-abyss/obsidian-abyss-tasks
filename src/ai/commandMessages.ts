export const partialWriteReviewMessage =
  'The request may be partly saved. Review the actual result before continuing.';
export const changedProjectSettingsMessage =
  'Project settings changed. Review the retained requested values before saving.';
export const unavailableWrittenTaskMessage =
  'The write settled, but a selected task is unavailable. Review the current result.';
export const unverifiedWrittenLinkMessage =
  'The note was saved; the task link could not be verified. Review the current result.';
export const unidentifiedWrittenTasksMessage =
  'The write finished, but its resulting tasks could not be identified. Review the note.';
export const pendingProjectConflictMessage =
  'The project changed while its earlier edits were pending. Review them before continuing.';
export const projectMoveFocusMessage =
  'Select the saved root task before moving it. The previous focus and proposal are retained.';
/** Fixed CommandMode chrome only. main supplies the host language (en/ru/zh); Node consumers default to English. */
export const writeJournalFailureMessage =
  'Could not save or record the result. Review the retained write journal before continuing.';
export const draftDispositionMessage =
  'Save these changes, keep them for later, discard them, or stay here?';
export const noteMoveConflictMessage =
  'Save or discard the pending changes to these notes before moving tasks. All current work is retained.';
export const completeWriteReadbackMessage =
  'The write settled, but the complete saved result could not be verified. Review the current source before continuing.';
export const changedNoteSectionReadbackMessage =
  'The note was written, but its changed section could not be verified. Read the current note before continuing.';
export const relatedContentReviewMessage =
  'Related content changed after the earlier write. Review the remaining proposal before saving.';
export const mergeAssessmentReviewMessage =
  'The earlier write invalidated the merge assessment. The source is retained for a fresh review.';
export const savedContentStatusMessage =
  'Status uses ordinary completion, recurrence, deletion, timer and blocker rules after the content is saved.';
export const changedProposalMessage =
  'The proposal changed while this input was recorded. Review the current version before confirming.';
export const microphoneUnavailableMessage = 'Microphone unavailable. Try the microphone again.';
export const recordingFailedMessage = 'Recording failed. Try the microphone again.';

const russian = {
  'Add to AI context': 'Добавить в ИИ-контекст',
  'Review the prepared changes before saving them.':
    'Проверьте подготовленные изменения перед сохранением.',
  queued: 'в очереди',
  Dictation: 'Диктовка',
  Continuous: 'Непрерывный ввод',
  'Continuous voice is active in another panel.': 'Непрерывный ввод включён в другой панели.',
  'Finishing recording…': 'Завершаю запись…',
  'Microphone paused': 'Микрофон на паузе',
  'Microphone stopped': 'Микрофон выключен',
  'Starting microphone…': 'Запускаю микрофон…',
  'Recording…': 'Записываю…',
  'Stop dictation': 'Остановить диктовку',
  'Microphone startup timed out. Try the microphone again.':
    'Микрофон не запустился вовремя. Попробуйте снова.',
  'Microphone · right-click for input mode': 'Микрофон · правая кнопка — режим ввода',
  'Voice queue is full. Text retained for review.':
    'Очередь голосовых команд заполнена. Текст оставлен для проверки.',

  'New note · Content after template': 'Новая заметка · Текст после шаблона',
  'Command needs attention. Press Q to continue.':
    'Нужно ваше внимание. Нажмите Q, чтобы продолжить.',
  'Command is waiting for your answer. Press Q to continue.':
    'Агент ждёт ответа. Нажмите Q, чтобы продолжить.',
  'Changes saved. Press Q to continue.': 'Изменения сохранены. Нажмите Q, чтобы продолжить.',
  'Command ready. Press Q to review.': 'Результат готов. Нажмите Q, чтобы посмотреть.',
  'Saved.': 'Сохранено.',
  'The new note would not match the Projects membership query. Check the project template and creation folder in Projects settings.':
    'Новая заметка не соответствует запросу отбора проектов. Проверьте шаблон и папку для новых проектов в настройках.',
  'The project destination is excluded by the task source settings.':
    'Место создания проекта исключено настройками источников задач.',
  'The configured project template could not be found. Choose an existing template in Projects settings.':
    'Шаблон проекта не найден. Выберите существующий шаблон в настройках проектов.',
  'The configured project template requires a compatible, enabled Templater plugin.':
    'Для шаблона проекта нужен включённый плагин Templater совместимой версии.',
  'The configured project template did not finish. Inspect the created note and the Templater console before retrying.':
    'Не удалось завершить обработку шаблона проекта. Перед повторной попыткой проверьте созданную заметку и консоль Templater.',
  'Other changes saved.': 'Остальные изменения сохранены.',
  'Project “{name}” remains pending. {detail}': 'Проект «{name}» остался в черновике. {detail}',
  'Saving…': 'Сохраняю…',
  'Updating draft…': 'Обновляю черновик…',
  'Working…': 'Думаю…',
  'Ready.': 'Готово.',
  'Could not complete the request.': 'Не удалось выполнить запрос.',
  'Retry the unfinished part of your request.': 'Повторите невыполненную часть запроса.',
  'There are no changes to save.': 'Нет изменений для сохранения.',
  'Waiting for your command.': 'Жду вашу команду.',
  'Ready for review.': 'Готово к проверке.',
  'Ready. Enter to save.': 'Готово. Enter — сохранить.',
  'Selected changes saved. The rest is pending.':
    'Выбранные изменения сохранены. Остальные ожидают сохранения.',
  'Status saved. Pending content is retained for review.':
    'Статус сохранён. Остальные изменения оставлены для проверки.',
  'Current work retained.': 'Текущая работа сохранена в черновике.',
  'Stopped. Your draft is retained.': 'Остановлено. Черновик сохранён.',
  'Draft discarded.': 'Черновик удалён.',
  'Draft discarded. Ready to continue.': 'Черновик удалён. Можно продолжать.',
  'Prepare a fresh preview from the current source.':
    'Подготовьте новый предпросмотр по текущему источнику.',
  'Review this preview again.': 'Проверьте этот предпросмотр ещё раз.',
  'The source changed. Review a fresh preview.':
    'Источник изменился. Проверьте новый предпросмотр.',
  'Finish or reconcile the previous operation first.':
    'Сначала завершите или проверьте предыдущую операцию.',
  'The note preview is not ready to save.': 'Предпросмотр заметки ещё не готов к сохранению.',
  'Could not prepare the selected changes. Your proposal is retained.':
    'Не удалось подготовить выбранные изменения. Предложение сохранено.',
  [writeJournalFailureMessage]:
    'Не удалось сохранить или записать результат. Проверьте сохранённый журнал перед продолжением.',
  'The earlier result is unresolved. Acknowledge it before starting independent work.':
    'Результат предыдущей операции не выяснен. Подтвердите это перед началом новой работы.',
  'Keep this draft in history or discard it before starting a new session?':
    'Оставить черновик в истории или удалить перед началом новой сессии?',
  'Could not retain this session. Keep it open and try again.':
    'Не удалось сохранить сессию. Оставьте её открытой и повторите попытку.',
  [draftDispositionMessage]: 'Сохранить изменения, отложить, удалить или остаться здесь?',
  'Could not verify the requested selection.': 'Не удалось проверить выбранные объекты.',
  'That task changed. Read it again before opening it.':
    'Задача изменилась. Прочитайте её снова перед открытием.',
  'Opening task…': 'Открываю задачу…',
  'Choose at most five working entities.': 'Выберите не более пяти рабочих объектов.',
  'The project changed before it could be selected.': 'Проект изменился до завершения выбора.',
  'Use the exact current proposal and node for draft selection.':
    'Для выбора черновика нужны текущие предложение и узел.',
  'Only the current unsaved root can be discarded.':
    'Удалить можно только текущую несохранённую корневую задачу.',
  'Could not change the draft status.': 'Не удалось изменить статус черновика.',
  'This proposal is too large. Save or split it first.':
    'Предложение слишком большое. Сначала сохраните или разделите его.',
  'Resolve the previous write before changing this proposal.':
    'Проверьте предыдущую запись перед изменением предложения.',
  'This command is too long. Shorten it before sending; your full input is retained.':
    'Команда слишком длинная. Сократите её перед отправкой; весь текст сохранён.',
  'Read the complete task plan before staging it.':
    'Прочитайте весь план задачи перед подготовкой изменений.',
  'Refine the current note proposal to retain its pending sections.':
    'Уточните текущее предложение заметки, чтобы сохранить ожидающие изменения разделов.',
  [pendingProjectConflictMessage]:
    'Проект изменился, пока предыдущие правки ожидали сохранения. Проверьте их перед продолжением.',
  [noteMoveConflictMessage]:
    'Сохраните или отмените изменения этих заметок перед переносом задач. Вся текущая работа сохранена.',
  [savedContentStatusMessage]:
    'После сохранения содержимого статус применяет обычные правила завершения, повторения, удаления, таймера и блокировок.',
  'Custom servers require an Obsidian desktop runtime with secure HTTP support.':
    'Для подключения к своему серверу нужна настольная версия Obsidian с поддержкой запросов без переадресации.',
  'Could not access the ChatGPT connection in Obsidian secret storage.':
    'Не удалось получить подключение ChatGPT из хранилища секретов Obsidian.',
  'Sign in with ChatGPT requires Obsidian desktop.':
    'Для входа с ChatGPT нужна настольная версия Obsidian.',
  'Sign in with ChatGPT in the LLM settings and try again.':
    'Войдите с ChatGPT в настройках LLM и повторите попытку.',
  'ChatGPT plan use is unavailable for this account or workspace. Check the connection in LLM settings.':
    'Тариф ChatGPT недоступен для этого аккаунта или рабочего пространства. Проверьте подключение в настройках LLM.',
  'The ChatGPT plan limit was reached. Open Manage usage in LLM settings.':
    'Достигнут лимит тарифа ChatGPT. Откройте управление расходом в настройках LLM.',
  'Signed out locally. Disconnect Abyss Tasks in ChatGPT settings to confirm revocation.':
    'Вы вышли из аккаунта на этом устройстве. Отключите Abyss Tasks в настройках ChatGPT, чтобы подтвердить отзыв доступа.',
  'Save an API key for the selected provider.': 'Сохраните API-ключ выбранного провайдера.',
  'Could not access the API key in Obsidian secret storage.':
    'Не удалось получить API-ключ из хранилища секретов Obsidian.',
  'The provider rejected the API key or its permissions.':
    'Провайдер отклонил API-ключ или его разрешения.',
  'Check your provider billing or credits before trying again.':
    'Проверьте оплату или баланс провайдера перед повторной попыткой.',
  'The provider rate limit was reached. Try again later.':
    'Достигнут лимит запросов провайдера. Попробуйте позже.',
  'The provider request failed. Check the connection and try again.':
    'Запрос к провайдеру не выполнен. Проверьте соединение и повторите попытку.',
  'The provider returned an unreadable response.': 'Провайдер вернул нечитаемый ответ.',
  'The provider or model configuration is not supported.':
    'Настройки провайдера или модели не поддерживаются.',
  'Shorten the Brave query to 600 characters and 75 words.':
    'Сократите запрос Brave до 600 символов и 75 слов.',
  'The request was cancelled locally. Remote work may still finish.':
    'Запрос отменён локально. Удалённая обработка может завершиться.',
  'The provider took too long. Remote work may still finish.':
    'Провайдер не ответил вовремя. Удалённая обработка может завершиться.',
  'Earlier provider requests are still finishing. Try again shortly.':
    'Предыдущие запросы ещё завершаются. Повторите попытку чуть позже.',
  'The provider request or response exceeds the size limit.':
    'Запрос или ответ провайдера превышает допустимый размер.',
  'Recognizing speech…': 'Распознаю речь…',
  'Listening…': 'Слушаю…',
  'Voice is catching up. Wait, then use the microphone again.':
    'Обработка речи ещё идёт. Подождите и снова включите микрофон.',
  'Voice kept as text. Review before sending.':
    'Речь сохранена как текст. Проверьте перед отправкой.',
  'No clear speech recognized. Try again or type your command.':
    'Не удалось распознать речь. Повторите попытку или введите команду.',
  'Voice recognition took too long. Try the microphone again.':
    'Распознавание заняло слишком много времени. Включите микрофон снова.',
  'Untitled session': 'Сессия без названия',
  'Quick capture controls': 'Управление быстрым вводом',
  History: 'История',
  'Search history': 'Поиск по истории',
  'Clear history': 'Очистить историю',
  'Delete session': 'Удалить сессию',
  'Could not clear history': 'Не удалось очистить историю',
  'Could not delete session': 'Не удалось удалить сессию',
  'Opening session…': 'Открываю сессию…',
  'Could not open command history.': 'Не удалось открыть историю команд.',
  'Updating history…': 'Обновляю историю…',
  'No sessions yet': 'Пока нет сессий',
  'No matching sessions': 'Нет подходящих сессий',
  'Incomplete saved tree. Review current source to see the rest.':
    'Сохранена часть дерева. Проверьте текущий источник, чтобы увидеть остальное.',
  CommandMode: 'CommandMode',
  Microphone: 'Микрофон',
  Send: 'Отправить',
  Stop: 'Остановить',
  Cancel: 'Отмена',
  Command: 'Команда',
  'Could not start voice input': 'Не удалось запустить голосовой ввод',
  'What would you like to do?': 'Что вы хотите сделать?',
  'Could not retain command session': 'Не удалось сохранить сессию команд',
  'Add task': 'Добавить задачу',
  'Task name…': 'Название задачи…',
  'Continuous voice': 'Непрерывный голосовой ввод',
  'Continuous voice. Click to start or stop listening.':
    'Непрерывный ввод. Нажмите, чтобы начать или остановить запись.',
  'Finish recording, then edit and send the text.':
    'Завершите запись, затем отредактируйте и отправьте текст.',
  'Could not run command': 'Не удалось выполнить команду',
  'Could not stop command': 'Не удалось остановить команду',
  'Save proposal': 'Сохранить предложение',
  'Needs your answer.': 'Нужен ваш ответ.',
  'Could not display the note preview. Edit it or reopen CommandMode to retry.':
    'Не удалось показать заметку. Измените её или снова откройте CommandMode.',
  'Loading note preview…': 'Загружаю предпросмотр заметки…',
  'Could not open task': 'Не удалось открыть задачу',
  'New session': 'Новая сессия',
  'Could not start a new session': 'Не удалось начать новую сессию',
  'Save and continue': 'Сохранить и продолжить',
  'Keep for later': 'Отложить',
  'Discard draft': 'Удалить черновик',
  'Could not change session': 'Не удалось сменить сессию',
  'Review current source': 'Проверить текущий источник',
  'Could not review session': 'Не удалось проверить сессию',
  'Acknowledge uncertain result and start new': 'Подтвердить неизвестный результат и начать заново',
  'Could not retain uncertain result': 'Не удалось сохранить неизвестный результат',
  'Could not open session': 'Не удалось открыть сессию',
  'This note does not exist yet.': 'Эта заметка ещё не существует.',
  Note: 'Заметка',
  'Selected section': 'Выбранный раздел',
  'End of selection.': 'Конец выбранного содержимого.',
  'More content remains; ask to continue.': 'Есть ещё содержимое; попросите продолжить.',
  'Full note': 'Вся заметка',
  'Historical read · Current content unverified':
    'Историческое чтение · Текущее содержимое не проверено',
  'Written · Current content unverified · Proposed changes':
    'Записано · Текущее содержимое не проверено · Предлагаемые изменения',
  'Write outcome unverified · Proposed changes':
    'Результат записи не проверен · Предлагаемые изменения',
  'Could not display note content.': 'Не удалось показать содержимое заметки.',
  'New note · Complete preview': 'Новая заметка · Полный предпросмотр',
  'Changed sections · Complete preview': 'Изменённые разделы · Полный предпросмотр',
  'Changed section': 'Изменённый раздел',
  'Project “{name}” was created. Review its tasks. {detail}':
    'Проект «{name}» создан. Проверьте его задачи. {detail}',
  'Choose a configured task status.': 'Выберите доступный статус задачи.',
  'Delete on completion': 'Удалить при выполнении',
  'Keep on completion': 'Сохранить при выполнении',
  'Remove tags {tags}': 'Убрать теги {tags}',
  'Clear {fields}': 'Очистить {fields}',
  'New tasks': 'Новые задачи',
  'Review the task fields and keep each project draft within 19 task nodes.':
    'Проверьте поля задач. В черновик проекта можно добавить до 19 задач с учётом подзадач.',
  'The new project’s task destination could not be verified.':
    'Не удалось подтвердить место для задач в новом проекте.',
  'New project': 'Новый проект',
  'Move to': 'Переместить в',
  'Unsupported status': 'Неподдерживаемый статус',
  'No status': 'Без статуса',
  'Unavailable property': 'Недоступное свойство',
  'Could not display property.': 'Не удалось показать свойство.',
  'Default status': 'Статус по умолчанию',
  'Could not render the task text.': 'Не удалось отобразить текст задачи.',
  'Could not focus this task': 'Не удалось выбрать эту задачу',
  'Could not expand the complete task tree.': 'Не удалось раскрыть всё дерево задачи.',
  'The selected changes no longer match this proposal. Review the current version.':
    'Выбранные изменения больше не соответствуют предложению. Проверьте текущую версию.',
  'These changes depend on other pending work. Include that work in this save?':
    'Эти изменения зависят от других ожидающих правок. Сохранить их вместе?',
  'This task needs its unsaved parent. Save the parent too, or keep both pending?':
    'Задаче нужен несохранённый родитель. Сохранить его тоже или оставить обе задачи в черновике?',
  'The selected write settled, but its remaining preview needs review. Do not repeat the write.':
    'Выбранная запись завершена, но оставшийся предпросмотр требует проверки. Не повторяйте запись.',
  'Continuation · {detail}': 'Продолжение · {detail}',
  '{part} excerpt · More content remains; ask to continue or read the full note.':
    'Фрагмент: {part} · Есть ещё содержимое; попросите продолжить или прочитать всю заметку.',
  '{part} · Complete selection': '{part} · Выбрано полностью',
  '{scope} · Complete preview': '{scope} · Полный предпросмотр',
  'Changed section · {label}': 'Изменённый раздел · {label}',
  [projectMoveFocusMessage]:
    'Перед переносом выберите сохранённую корневую задачу. Предыдущий выбор и предложение сохранены.',
  [changedProposalMessage]:
    'Предложение изменилось во время записи. Проверьте текущую версию перед подтверждением.',
  'Listen continuously, or transcribe for editing?':
    'Слушать непрерывно или записывать текст для редактирования?',
  'Continuous voice selected. Use the microphone to stop.':
    'Выбран непрерывный ввод. Микрофон останавливает запись.',
  'Dictation stays in the input for editing.': 'Диктовка остаётся в поле для редактирования.',
  'Keep the unsaved draft for later, or abandon it?':
    'Оставить несохранённый черновик на потом или удалить?',
  'Looking up the requested content…': 'Ищу нужное содержимое…',
  'Researching…': 'Ищу информацию…',
  'Stopped after the last admitted write. Review the result before continuing.':
    'Остановлено после последней принятой записи. Проверьте результат перед продолжением.',
  [completeWriteReadbackMessage]:
    'Запись завершилась, но полный сохранённый результат не удалось проверить. Проверьте текущий источник перед продолжением.',
  [unavailableWrittenTaskMessage]:
    'Запись завершена, но выбранная задача недоступна. Проверьте текущий результат.',
  [unverifiedWrittenLinkMessage]:
    'Заметка сохранена; ссылку в задаче проверить не удалось. Проверьте текущий результат.',
  [relatedContentReviewMessage]:
    'Связанное содержимое изменилось после предыдущей записи. Проверьте оставшееся предложение перед сохранением.',
  [mergeAssessmentReviewMessage]:
    'Предыдущая запись изменила условия объединения. Источник оставлен для повторной проверки.',
  'The note was saved, but the reviewed task link no longer matches.':
    'Заметка сохранена, но проверенная ссылка в задаче больше не соответствует ей.',
  'The note was saved, but its link could not be verified.':
    'Заметка сохранена, но проверить ссылку не удалось.',
  'The copied content needs review before removing its source.':
    'Проверьте скопированное содержимое перед удалением источника.',
  'The reviewed destination is unavailable.': 'Проверенное место назначения недоступно.',
  'The source preservation check no longer matches this proposal.':
    'Проверка сохранности источника больше не соответствует предложению.',
  'Stopped before the write was admitted. Your draft is retained.':
    'Остановлено до принятия записи. Черновик сохранён.',
  'The write result is unknown. Check the actual note before retrying.':
    'Результат записи неизвестен. Проверьте заметку перед повторной попыткой.',
  'The write receipt could not be verified. Do not repeat the write.':
    'Не удалось проверить подтверждение записи. Не повторяйте запись.',
  [partialWriteReviewMessage]:
    'Запрос мог сохраниться частично. Проверьте результат перед продолжением.',
  'The project write finished without a verified result.':
    'Запись проекта завершена без проверенного результата.',
  'The project changed again before it could be verified.':
    'Проект снова изменился до завершения проверки.',
  'The moved task could not be identified. Review the source and destination.':
    'Не удалось определить перенесённую задачу. Проверьте источник и место назначения.',
  'The moved task changed before it could be verified.':
    'Перенесённая задача изменилась до завершения проверки.',
  'The note write finished without a verified result.':
    'Запись заметки завершена без проверенного результата.',
  [changedNoteSectionReadbackMessage]:
    'Заметка записана, но проверить изменённый раздел не удалось. Прочитайте текущую заметку перед продолжением.',
  'The note changed before its edited section could be verified.':
    'Заметка изменилась до проверки отредактированного раздела.',
  [unidentifiedWrittenTasksMessage]:
    'Запись завершена, но определить полученные задачи не удалось. Проверьте заметку.',
  'The selected task changed before it could be verified.':
    'Выбранная задача изменилась до завершения проверки.',
  'An affected hierarchy root could not be verified.':
    'Не удалось проверить затронутую корневую задачу.',
  'The task changed, but its final state could not be verified.':
    'Задача изменилась, но проверить итоговое состояние не удалось.',
  'The task changed before its current tree could be verified.':
    'Задача изменилась до проверки текущего дерева.',
  'The task ancestry could not be verified within its limit.':
    'Не удалось проверить цепочку родителей задачи в пределах лимита.',
  [changedProjectSettingsMessage]:
    'Настройки проекта изменились. Проверьте сохранённые запрошенные значения перед записью.',
  'Project settings could not be checked.': 'Не удалось проверить настройки проекта.',
  'The saved task has no exact correspondence. Review its status separately.':
    'Не удалось точно сопоставить сохранённую задачу. Проверьте её статус отдельно.',
  'This preview expired. Review a refreshed proposal before saving.':
    'Срок действия предпросмотра истёк. Проверьте обновлённое предложение перед сохранением.',
  'The request was stopped.': 'Запрос остановлен.',
  'The vault is still updating. Try again shortly.':
    'Хранилище ещё обновляется. Попробуйте чуть позже.',
  'This operation is unavailable.': 'Эта операция недоступна.',
  'This change was not saved. {detail} Your proposal is retained.':
    'Изменение не сохранено. {detail} Предложение сохранено.',
  You: 'Вы',
  Assistant: 'Помощник',
  Start: 'Начало',
  End: 'Конец',
  [microphoneUnavailableMessage]: 'Микрофон недоступен. Попробуйте включить его снова.',
  'Voice input paused. Try the microphone again.':
    'Голосовой ввод приостановлен. Включите микрофон снова.',
  'Voice processing failed. Try the microphone again.':
    'Не удалось обработать речь. Включите микрофон снова.',
  'Could not use the microphone. Check permission and try again.':
    'Не удалось включить микрофон. Проверьте разрешение и повторите попытку.',
  'Recording is too large. Try a shorter command.':
    'Запись слишком большая. Попробуйте более короткую команду.',
  [recordingFailedMessage]: 'Запись не удалась. Включите микрофон снова.',
  'Recording reached one minute. Try a shorter command.':
    'Запись достигла одной минуты. Попробуйте более короткую команду.',
  'Recording could not finish. Try the microphone again.':
    'Не удалось завершить запись. Включите микрофон снова.',
  'No clear speech captured. Try again or type your command.':
    'Разборчивая речь не записана. Повторите попытку или введите команду.',
  'Recording could not restart. Try the microphone again.':
    'Не удалось возобновить запись. Включите микрофон снова.',
  'Could not release voice processing. Reopen CommandMode.':
    'Не удалось завершить обработку речи. Откройте CommandMode заново.',
  'Could not finish the recorder. Audio was discarded.':
    'Не удалось завершить запись. Аудио удалено.',
  'The task content change is invalid.': 'Изменение содержимого задачи недопустимо.',
  'The task content write could not be confirmed.':
    'Не удалось подтвердить запись содержимого задачи.',
  'No {entity} matches for “{query}” in the searched scope. Change the search?':
    'По запросу «{query}» ({entity}) в проверенной области ничего не найдено. Изменить поиск?',
  'Multiple {entity} matches for “{query}” in the searched scope. Which one?':
    'По запросу «{query}» ({entity}) в проверенной области найдено несколько вариантов. Какой выбрать?',
  'The {entity} search for “{query}” is incomplete. Continue?':
    'Поиск «{query}» ({entity}) ещё не завершён. Продолжить?',
  'The catalog marks “{query}” as unavailable for changes. Choose another field?':
    'Каталог не разрешает изменять «{query}». Выбрать другое поле?',
} as const;
export type CommandMessage = keyof typeof russian;
const chinese = {
  'Add to AI context': '添加到 AI 上下文',
  'Review the prepared changes before saving them.': '保存前请先检查已准备的更改。',
  queued: '排队中',
  Dictation: '听写',
  Continuous: '连续输入',
  'Continuous voice is active in another panel.': '连续语音已在另一个面板中启用。',
  'Finishing recording…': '正在结束录音…',
  'Microphone paused': '麦克风已暂停',
  'Microphone stopped': '麦克风已关闭',
  'Starting microphone…': '正在启动麦克风…',
  'Recording…': '正在录音…',
  'Stop dictation': '停止听写',
  'Microphone startup timed out. Try the microphone again.': '麦克风启动超时。请再试一次。',
  'Microphone · right-click for input mode': '麦克风 · 右键选择输入模式',
  'Voice queue is full. Text retained for review.': '语音队列已满。文本已保留供检查。',
  'New note · Content after template': '新笔记 · 模板后的内容',
  'Command needs attention. Press Q to continue.': '需要你的确认。按 Q 继续。',
  'Command is waiting for your answer. Press Q to continue.': '命令正在等待你的回答。按 Q 继续。',
  'Changes saved. Press Q to continue.': '更改已保存。按 Q 继续。',
  'Command ready. Press Q to review.': '结果已就绪。按 Q 查看。',
  'Saved.': '已保存。',
  'The new note would not match the Projects membership query. Check the project template and creation folder in Projects settings.':
    '新笔记不符合项目筛选条件。请在项目设置中检查项目模板和创建文件夹。',
  'The project destination is excluded by the task source settings.':
    '项目创建位置已被任务来源设置排除。',
  'The configured project template could not be found. Choose an existing template in Projects settings.':
    '找不到已配置的项目模板。请在项目设置中选择现有模板。',
  'The configured project template requires a compatible, enabled Templater plugin.':
    '已配置的项目模板需要启用兼容版本的 Templater 插件。',
  'The configured project template did not finish. Inspect the created note and the Templater console before retrying.':
    '项目模板未能完成处理。重试前请检查已创建的笔记和 Templater 控制台。',
  'Other changes saved.': '其余更改已保存。',
  'Project “{name}” remains pending. {detail}': '项目「{name}」仍待处理。{detail}',
  'Saving…': '正在保存…',
  'Updating draft…': '正在更新草稿…',
  'Working…': '处理中…',
  'Ready.': '就绪。',
  'Could not complete the request.': '无法完成请求。',
  'Retry the unfinished part of your request.': '请重试请求中未完成的部分。',
  'There are no changes to save.': '没有可保存的更改。',
  'Waiting for your command.': '等待你的命令。',
  'Ready for review.': '可供检查。',
  'Ready. Enter to save.': '就绪。按 Enter 保存。',
  'Selected changes saved. The rest is pending.': '已保存所选更改。其余仍待保存。',
  'Status saved. Pending content is retained for review.': '状态已保存。其余更改已保留供检查。',
  'Current work retained.': '当前工作已保留。',
  'Stopped. Your draft is retained.': '已停止。草稿已保留。',
  'Draft discarded.': '草稿已丢弃。',
  'Draft discarded. Ready to continue.': '草稿已丢弃。可以继续。',
  'Prepare a fresh preview from the current source.': '请根据当前来源准备新的预览。',
  'Review this preview again.': '请再次检查此预览。',
  'The source changed. Review a fresh preview.': '来源已更改。请检查新的预览。',
  'Finish or reconcile the previous operation first.': '请先完成或核对上一次操作。',
  'The note preview is not ready to save.': '笔记预览尚未准备好保存。',
  'Could not prepare the selected changes. Your proposal is retained.':
    '无法准备所选更改。提案已保留。',
  [writeJournalFailureMessage]: '无法保存或记录结果。继续前请检查保留的写入日志。',
  'The earlier result is unresolved. Acknowledge it before starting independent work.':
    '先前结果尚未确认。开始新工作前请先确认。',
  'Keep this draft in history or discard it before starting a new session?':
    '开始新会话前，要保留此草稿到历史记录，还是丢弃？',
  'Could not retain this session. Keep it open and try again.':
    '无法保留此会话。请保持打开并重试。',
  [draftDispositionMessage]: '保存这些更改、稍后处理、丢弃，还是留在这里？',
  'Could not verify the requested selection.': '无法验证所选内容。',
  'That task changed. Read it again before opening it.': '该任务已更改。打开前请重新读取。',
  'Opening task…': '正在打开任务…',
  'Choose at most five working entities.': '最多选择五个工作对象。',
  'The project changed before it could be selected.': '项目在选定前已发生变化。',
  'Use the exact current proposal and node for draft selection.':
    '草稿选择需要使用当前提案和节点。',
  'Only the current unsaved root can be discarded.': '只能丢弃当前未保存的根任务。',
  'Could not change the draft status.': '无法更改草稿状态。',
  'This proposal is too large. Save or split it first.': '此提案过大。请先保存或拆分。',
  'Resolve the previous write before changing this proposal.': '更改此提案前，请先处理上一次写入。',
  'This command is too long. Shorten it before sending; your full input is retained.':
    '此命令过长。发送前请缩短；完整输入已保留。',
  'Read the complete task plan before staging it.': '暂存前请先阅读完整任务计划。',
  'Refine the current note proposal to retain its pending sections.':
    '请完善当前笔记提案，以保留待处理的章节。',
  [pendingProjectConflictMessage]: '项目在先前编辑等待保存时发生了变化。继续前请先检查。',
  [noteMoveConflictMessage]: '移动任务前请先保存或丢弃这些笔记的待处理更改。当前工作已全部保留。',
  [savedContentStatusMessage]: '内容保存后，状态会应用常规的完成、重复、删除、计时器和阻塞规则。',
  'Custom servers require an Obsidian desktop runtime with secure HTTP support.':
    '自定义服务器需要支持安全 HTTP 的 Obsidian 桌面版。',
  'Could not access the ChatGPT connection in Obsidian secret storage.':
    '无法从 Obsidian 密钥存储读取 ChatGPT 连接。',
  'Sign in with ChatGPT requires Obsidian desktop.': '使用 ChatGPT 登录需要 Obsidian 桌面版。',
  'Sign in with ChatGPT in the LLM settings and try again.': '请在 LLM 设置中登录 ChatGPT 后重试。',
  'ChatGPT plan use is unavailable for this account or workspace. Check the connection in LLM settings.':
    '此账号或工作区无法使用 ChatGPT 套餐。请在 LLM 设置中检查连接。',
  'The ChatGPT plan limit was reached. Open Manage usage in LLM settings.':
    '已达到 ChatGPT 套餐限额。请在 LLM 设置中打开用量管理。',
  'Signed out locally. Disconnect Abyss Tasks in ChatGPT settings to confirm revocation.':
    '已在本机退出。请在 ChatGPT 设置中断开 Abyss Tasks 以确认撤销。',
  'Save an API key for the selected provider.': '请为所选提供商保存 API 密钥。',
  'Could not access the API key in Obsidian secret storage.':
    '无法从 Obsidian 密钥存储读取 API 密钥。',
  'The provider rejected the API key or its permissions.': '提供商拒绝了 API 密钥或其权限。',
  'Check your provider billing or credits before trying again.': '重试前请检查提供商账单或余额。',
  'The provider rate limit was reached. Try again later.': '已达到提供商请求限额。请稍后再试。',
  'The provider request failed. Check the connection and try again.':
    '提供商请求失败。请检查连接后重试。',
  'The provider returned an unreadable response.': '提供商返回了无法读取的响应。',
  'The provider or model configuration is not supported.': '不支持该提供商或模型配置。',
  'Shorten the Brave query to 600 characters and 75 words.':
    '请将 Brave 查询缩短到 600 个字符和 75 个词以内。',
  'The request was cancelled locally. Remote work may still finish.':
    '请求已在本地取消。远端处理可能仍会完成。',
  'The provider took too long. Remote work may still finish.':
    '提供商响应超时。远端处理可能仍会完成。',
  'Earlier provider requests are still finishing. Try again shortly.':
    '先前的提供商请求仍在完成。请稍后再试。',
  'The provider request or response exceeds the size limit.': '提供商请求或响应超出大小限制。',
  'Recognizing speech…': '正在识别语音…',
  'Listening…': '正在聆听…',
  'Voice is catching up. Wait, then use the microphone again.':
    '语音仍在处理。请稍候再使用麦克风。',
  'Voice kept as text. Review before sending.': '语音已转为文本。发送前请检查。',
  'No clear speech recognized. Try again or type your command.':
    '未能识别清晰语音。请重试或输入命令。',
  'Voice recognition took too long. Try the microphone again.': '语音识别超时。请再次使用麦克风。',
  'Untitled session': '未命名会话',
  'Quick capture controls': '快速捕获控件',
  History: '历史记录',
  'Search history': '搜索历史',
  'Clear history': '清空历史',
  'Delete session': '删除会话',
  'Could not clear history': '无法清空历史',
  'Could not delete session': '无法删除会话',
  'Opening session…': '正在打开会话…',
  'Could not open command history.': '无法打开命令历史。',
  'Updating history…': '正在更新历史…',
  'No sessions yet': '暂无会话',
  'No matching sessions': '没有匹配的会话',
  'Incomplete saved tree. Review current source to see the rest.':
    '已保存部分任务树。请检查当前来源以查看其余内容。',
  CommandMode: 'CommandMode',
  Microphone: '麦克风',
  Send: '发送',
  Stop: '停止',
  Cancel: '取消',
  Command: '命令',
  'Could not start voice input': '无法启动语音输入',
  'What would you like to do?': '你想做什么？',
  'Could not retain command session': '无法保留命令会话',
  'Add task': '添加任务',
  'Task name…': '任务名称…',
  'Continuous voice': '连续语音',
  'Continuous voice. Click to start or stop listening.': '连续语音。点击开始或停止聆听。',
  'Finish recording, then edit and send the text.': '结束录音后，编辑并发送文本。',
  'Could not run command': '无法执行命令',
  'Could not stop command': '无法停止命令',
  'Save proposal': '保存提案',
  'Needs your answer.': '需要你的回答。',
  'Could not display the note preview. Edit it or reopen CommandMode to retry.':
    '无法显示笔记预览。请编辑或重新打开 CommandMode 后重试。',
  'Loading note preview…': '正在加载笔记预览…',
  'Could not open task': '无法打开任务',
  'New session': '新会话',
  'Could not start a new session': '无法开始新会话',
  'Save and continue': '保存并继续',
  'Keep for later': '稍后处理',
  'Discard draft': '丢弃草稿',
  'Could not change session': '无法切换会话',
  'Review current source': '检查当前来源',
  'Could not review session': '无法检查会话',
  'Acknowledge uncertain result and start new': '确认不确定结果并重新开始',
  'Could not retain uncertain result': '无法保留不确定结果',
  'Could not open session': '无法打开会话',
  'This note does not exist yet.': '此笔记尚不存在。',
  Note: '笔记',
  'Selected section': '所选章节',
  'End of selection.': '所选内容结束。',
  'More content remains; ask to continue.': '还有更多内容；可请求继续。',
  'Full note': '完整笔记',
  'Historical read · Current content unverified': '历史读取 · 当前内容未验证',
  'Written · Current content unverified · Proposed changes': '已写入 · 当前内容未验证 · 建议更改',
  'Write outcome unverified · Proposed changes': '写入结果未验证 · 建议更改',
  'Could not display note content.': '无法显示笔记内容。',
  'New note · Complete preview': '新笔记 · 完整预览',
  'Changed sections · Complete preview': '已更改章节 · 完整预览',
  'Changed section': '已更改章节',
  'Project “{name}” was created. Review its tasks. {detail}':
    '项目「{name}」已创建。请检查其任务。{detail}',
  'Choose a configured task status.': '请选择已配置的任务状态。',
  'Delete on completion': '完成时删除',
  'Keep on completion': '完成时保留',
  'Remove tags {tags}': '移除标签 {tags}',
  'Clear {fields}': '清除 {fields}',
  'New tasks': '新任务',
  'Review the task fields and keep each project draft within 19 task nodes.':
    '请检查任务字段。每个项目草稿最多可包含 19 个任务节点。',
  'The new project’s task destination could not be verified.': '无法验证新项目的任务存放位置。',
  'New project': '新建项目',
  'Move to': '移动到',
  'Unsupported status': '不支持的状态',
  'No status': '无状态',
  'Unavailable property': '不可用属性',
  'Could not display property.': '无法显示属性。',
  'Default status': '默认状态',
  'Could not render the task text.': '无法渲染任务文本。',
  'Could not focus this task': '无法选中此任务',
  'Could not expand the complete task tree.': '无法展开完整任务树。',
  'The selected changes no longer match this proposal. Review the current version.':
    '所选更改已与此提案不匹配。请检查当前版本。',
  'These changes depend on other pending work. Include that work in this save?':
    '这些更改依赖其他待处理内容。是否一并保存？',
  'This task needs its unsaved parent. Save the parent too, or keep both pending?':
    '此任务需要未保存的父任务。一并保存父任务，还是都保留为待处理？',
  'The selected write settled, but its remaining preview needs review. Do not repeat the write.':
    '所选写入已完成，但剩余预览仍需检查。请勿重复写入。',
  'Continuation · {detail}': '继续 · {detail}',
  '{part} excerpt · More content remains; ask to continue or read the full note.':
    '{part} 摘录 · 还有更多内容；可请求继续或阅读完整笔记。',
  '{part} · Complete selection': '{part} · 已完整选择',
  '{scope} · Complete preview': '{scope} · 完整预览',
  'Changed section · {label}': '已更改章节 · {label}',
  [projectMoveFocusMessage]: '移动前请先选择已保存的根任务。先前焦点和提案已保留。',
  [changedProposalMessage]: '记录此输入时提案已更改。确认前请检查当前版本。',
  'Listen continuously, or transcribe for editing?': '连续聆听，还是转写后编辑？',
  'Continuous voice selected. Use the microphone to stop.': '已选择连续语音。使用麦克风可停止。',
  'Dictation stays in the input for editing.': '听写内容会保留在输入框中供编辑。',
  'Keep the unsaved draft for later, or abandon it?': '保留未保存草稿稍后处理，还是放弃？',
  'Looking up the requested content…': '正在查找请求的内容…',
  'Researching…': '正在检索…',
  'Stopped after the last admitted write. Review the result before continuing.':
    '已在最近一次确认写入后停止。继续前请检查结果。',
  [completeWriteReadbackMessage]: '写入已完成，但无法验证完整保存结果。继续前请检查当前来源。',
  [unavailableWrittenTaskMessage]: '写入已完成，但所选任务不可用。请检查当前结果。',
  [unverifiedWrittenLinkMessage]: '笔记已保存；无法验证任务链接。请检查当前结果。',
  [relatedContentReviewMessage]: '相关内容在先前写入后发生了变化。保存前请检查剩余提案。',
  [mergeAssessmentReviewMessage]: '先前写入使合并评估失效。来源已保留供重新检查。',
  'The note was saved, but the reviewed task link no longer matches.':
    '笔记已保存，但已检查的任务链接不再匹配。',
  'The note was saved, but its link could not be verified.': '笔记已保存，但无法验证其链接。',
  'The copied content needs review before removing its source.': '删除来源前请先检查已复制内容。',
  'The reviewed destination is unavailable.': '已检查的目标位置不可用。',
  'The source preservation check no longer matches this proposal.':
    '来源保留检查已与此提案不匹配。',
  'Stopped before the write was admitted. Your draft is retained.':
    '写入确认前已停止。草稿已保留。',
  'The write result is unknown. Check the actual note before retrying.':
    '写入结果未知。重试前请检查实际笔记。',
  'The write receipt could not be verified. Do not repeat the write.':
    '无法验证写入回执。请勿重复写入。',
  [partialWriteReviewMessage]: '请求可能已部分保存。继续前请检查实际结果。',
  'The project write finished without a verified result.': '项目写入已完成，但结果未经验证。',
  'The project changed again before it could be verified.': '项目在验证前再次发生变化。',
  'The moved task could not be identified. Review the source and destination.':
    '无法识别已移动的任务。请检查来源和目标。',
  'The moved task changed before it could be verified.': '已移动的任务在验证前发生了变化。',
  'The note write finished without a verified result.': '笔记写入已完成，但结果未经验证。',
  [changedNoteSectionReadbackMessage]: '笔记已写入，但无法验证更改的章节。继续前请阅读当前笔记。',
  'The note changed before its edited section could be verified.':
    '笔记在验证已编辑章节前发生了变化。',
  [unidentifiedWrittenTasksMessage]: '写入已完成，但无法识别得到的任务。请检查笔记。',
  'The selected task changed before it could be verified.': '所选任务在验证前发生了变化。',
  'An affected hierarchy root could not be verified.': '无法验证受影响的根任务。',
  'The task changed, but its final state could not be verified.':
    '任务已更改，但无法验证最终状态。',
  'The task changed before its current tree could be verified.': '任务在验证当前树之前发生了变化。',
  'The task ancestry could not be verified within its limit.': '无法在限制内验证任务的父级链。',
  [changedProjectSettingsMessage]: '项目设置已更改。保存前请检查保留的请求值。',
  'Project settings could not be checked.': '无法检查项目设置。',
  'The saved task has no exact correspondence. Review its status separately.':
    '无法精确对应已保存的任务。请单独检查其状态。',
  'This preview expired. Review a refreshed proposal before saving.':
    '此预览已过期。保存前请检查刷新后的提案。',
  'The request was stopped.': '请求已停止。',
  'The vault is still updating. Try again shortly.': '库仍在更新。请稍后再试。',
  'This operation is unavailable.': '此操作不可用。',
  'This change was not saved. {detail} Your proposal is retained.':
    '此更改未保存。{detail} 提案已保留。',
  You: '你',
  Assistant: '助手',
  Start: '开始',
  End: '结束',
  [microphoneUnavailableMessage]: '麦克风不可用。请再次尝试使用麦克风。',
  'Voice input paused. Try the microphone again.': '语音输入已暂停。请再次使用麦克风。',
  'Voice processing failed. Try the microphone again.': '语音处理失败。请再次使用麦克风。',
  'Could not use the microphone. Check permission and try again.':
    '无法使用麦克风。请检查权限后重试。',
  'Recording is too large. Try a shorter command.': '录音过大。请尝试更短的命令。',
  [recordingFailedMessage]: '录音失败。请再次尝试使用麦克风。',
  'Recording reached one minute. Try a shorter command.': '录音已达一分钟。请尝试更短的命令。',
  'Recording could not finish. Try the microphone again.': '无法完成录音。请再次使用麦克风。',
  'No clear speech captured. Try again or type your command.':
    '未捕获到清晰语音。请重试或输入命令。',
  'Recording could not restart. Try the microphone again.': '无法重新开始录音。请再次使用麦克风。',
  'Could not release voice processing. Reopen CommandMode.':
    '无法结束语音处理。请重新打开 CommandMode。',
  'Could not finish the recorder. Audio was discarded.': '无法完成录音。音频已丢弃。',
  'The task content change is invalid.': '任务内容更改无效。',
  'The task content write could not be confirmed.': '无法确认任务内容写入。',
  'No {entity} matches for “{query}” in the searched scope. Change the search?':
    '在已搜索范围内，找不到与「{query}」匹配的{entity}。要更改搜索吗？',
  'Multiple {entity} matches for “{query}” in the searched scope. Which one?':
    '在已搜索范围内，找到多个与「{query}」匹配的{entity}。要选哪一个？',
  'The {entity} search for “{query}” is incomplete. Continue?':
    '对「{query}」的{entity}搜索尚未完成。要继续吗？',
  'The catalog marks “{query}” as unavailable for changes. Choose another field?':
    '目录不允许更改「{query}」。要选择其他字段吗？',
} as const;

/** Older history files stored translated status text without a disposition. */
export function matchesStoredCommandMessage(text: string, message: CommandMessage): boolean {
  return text === message || text === russian[message] || text === chinese[message];
}

type CommandLocale = 'en' | 'ru' | 'zh';
const commandLocales = { ru: russian, zh: chinese } as const;
let activeLocale: CommandLocale = 'en';

export function configureCommandLocale(locale: string): void {
  const language = locale.toLowerCase().split(/[-_]/)[0];
  activeLocale = language === 'ru' || language === 'zh' ? language : 'en';
}

export function commandMessage(
  message: CommandMessage,
  values: Readonly<Record<string, string>> = {},
): string {
  const translated = activeLocale === 'en' ? message : commandLocales[activeLocale][message];
  return translated.replace(
    /\{([a-z]+)\}/g,
    (literal: string, key: string) => values[key] ?? literal,
  );
}

/** Used only for application diagnostics, never user or model messages. */
export function commandDiagnostic(message: string): string {
  return Object.prototype.hasOwnProperty.call(russian, message)
    ? commandMessage(message as CommandMessage)
    : message;
}
