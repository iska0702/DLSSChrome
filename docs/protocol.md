# Протокол локальной интеграции

## Native Messaging

Имя хоста `com.neuralchrome.host`. Сообщения UTF-8 JSON предваряются 32-битной длиной little-endian. Разрешён только зарегистрированный ID расширения.

| Команда | Аргументы | Ответ |
|---|---|---|
| ping | — | connected, version |
| probe | path | gpu, SDK runtime, signatures, features and API status |
| telemetry | — | NVAPI/DXGI GPU measurements |
| browse | — | path |
| startCapture | path, sharpness (0–1), inputHeight, outputHeight, targetFps (0, 60, 120) | port, session token |
| startScene | path, dlssMode, reflexMode, fgMode, targetFps | port, session token |

## Бинарный канал

После запуска хост создаёт дочерний renderer процесс и HTTP-канал на случайном порту localhost. Для каждого POST отправьте заголовок X-Neural-Token, для бинарных кадров Content-Type: application/octet-stream. Проверяется токен и Origin расширения. Канал закрывается по POST /stop, WM_CLOSE или после таймаута без кадров.

- POST /ready: сообщает готовность, фактические width/height входа и outputWidth/outputHeight выхода.
- POST /frame: для NIS width×height×4 байт RGBA8, top-left row-major. Если targetFps задан (60 или 120), после первого кадра нативный рендерер вычисляет промежуточный кадр из предыдущего и текущего в D3D12, масштабирует и предъявляет оба.
- POST /pair: совместимый режим передачи двух уже подготовленных RGBA8 кадров, сначала промежуточного, затем исходного.
- POST /motion-check: тестовый маршрут, эквивалентный /frame, с GPU readback центральной строки промежуточного кадра; доступен при включенной интерполяции после первого кадра.
- X-Neural-Sequence: необязательный идентификатор последовательно отправленного кадра; при повторении последнего идентификатора хост возвращает сохранённый ответ без повторного предъявления. Бинарный канал использует HTTP keep-alive.
- POST /frame: для совместимой 3D-сцены пакет little-endian: 8 float32 заголовка (jitter X/Y, camera X/Y/Z, previous camera X/Y/Z); далее width×height×4 RGBA8, width×height float32 нелинейной глубины [0,1], width×height×2 float32 нормализованных motion vectors от текущего пикселя к предыдущему, в top-left UV.
- POST /stop: освобождает рендерер и закрывает окно.

Совместимый пример использует левостороннюю камеру, вертикальный FOV 60°, near/far 0.1/40. Цвет и буферы геометрии вычисляются в одном WebGL2 MRT-pass. Данные камеры и jitter передаются отдельно. Native host вычисляет row-major матрицы камеры и предыдущего кадра, передаёт их slSetConstants. DLSS использует auto exposure для SDR.

Выход 1280×720. Вход зависит от slDLSSGetOptimalSettings. Получите рекомендованные размеры через /ready до создания framebuffer. Цветовой и глубинный буферы включают настоящую трёхмерную геометрию. Motion vectors включают перемещения камеры и объектов, фон имеет корректные векторы стационарной геометрии.

## Метрики

Present calls/s — количество успешных вызовов DXGI Present в измеренном интервале. Это не гарантия количества физических обновлений экрана. Для FG механизм использует DLSSGState::numFramesActuallyPresented и накопительный счётчик реально сгенерированных кадров, если функция доступна. GPU time NIS измеряется D3D12 timestamp query до и после вычислительного прохода. Системные поля GPU usage, temperature, VRAM предоставляются NVAPI; HAGS через D3DKMT.

## Документация

- https://github.com/NVIDIA-RTX/Streamline
- https://github.com/NVIDIA-RTX/Streamline_Sample
- https://github.com/NVIDIA/DLSS
- https://developer.nvidia.com/rtx/dlss
- https://developer.nvidia.com/rtx-video-sdk
- https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
- https://developer.chrome.com/docs/extensions/reference/api/tabCapture

Для реализации использованы также локальные ProgrammingGuide.md, ProgrammingGuideNIS.md, ProgrammingGuideDLSS.md, ProgrammingGuideDLSS_G.md, ProgrammingGuideReflex.md и ProgrammingGuideManualHooking.md из SDK 2.14.16.
