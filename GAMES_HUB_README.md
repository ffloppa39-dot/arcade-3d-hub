# 3D Arcade Collection — Единый запуск всех 3 игр

В этой папке собраны **3 полноценные браузерные 3D-игры** с моделями из Blender 4.5 (Draco GLB), видом от первого лица, синтезированным MP3-аудио и поддержкой ПК, геймпада и телефона.

## Запуск всей коллекции одной командой (ПК + телефон по Wi-Fi)

```bash
node scripts/serve_all.mjs
```

- **На ПК:** откройте `http://127.0.0.1:8080/` — откроется единый лаунчер-галерея с обложками всех 3 игр.
- **С телефона (в той же Wi-Fi сети):** откройте адрес `Phone: http://<IP>:8080/`, который выведется в консоль.

## Прямые ссылки на игры (через `serve_all.mjs`) или отдельный запуск

| Игра | Папка и README | URL в хабе | Отдельный запуск |
|---|---|---|---|
| **AUTOBAHN APEX** (Mercedes-AMG GT 63 S, День/Закат/Пасмурно/Ночь) | [README.md](./README.md) | `/autobahn/` | `npm run preview` |
| **KAIKO-9: HADAL DESCENT** (Батискаф, Марианская впадина, 3D-Сонар, Левиафан) | [kaiko-9-hadal-descent/README.md](./kaiko-9-hadal-descent/README.md) | `/kaiko9/` | `cd kaiko-9-hadal-descent && npm run preview` |
| **ORBITAL SIGNAL // 1989** (Кольца Сатурна, Zero-G, VHS 1989, ЭЛТ-кокпит) | [orbital-signal-1989/README.md](./orbital-signal-1989/README.md) | `/orbital89/` | `cd orbital-signal-1989 && npm run preview` |
