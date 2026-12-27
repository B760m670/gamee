# Проверка независимой сети

Проверяемая реализация — `0c01b08`. В `5aadeeb` обновлены инструкции и работа теста с системным экраном эмулятора. Исполняемый код приложения и ядра между этими ревизиями одинаковый. [Сборка 3](https://github.com/B760m670/gamee/actions/runs/52063139047) сохраняет тестовые артефакты отдельно от каналов распространения SpiritChat.

## Локальный прогон Linux

| Проверка | Результат |
| --- | --- |
| p2p-core | 94 модульных и 32 интеграционных, всего 126 |
| ledger-core | 50 |
| crypto-core | 117 модульных и 8 интеграционных |
| crypto-core-ffi | 3 модульных и 12 интеграционных |
| Итого Rust | 316 прошли, 0 ошибок |
| Интерфейс клиентов | TypeScript без ошибок, совпали имена 69 методов Android и iOS, 10 тестов чата и 4 теста ссылок прошли |
| Expo | Собраны клиентские пакеты Hermes для Android и iOS |
| Kotlin/JVM + нативная библиотека | Запуск оператора, привязка мобильного клиента, отклонение некорректного списка, перезапуск и очистка адресов прошли |
| Регрессии Kotlin/JVM | Одностороннее первое подключение, сообщение, подтверждение и ответ, восстановление очереди и состояния шифрования, медиа из нескольких частей, группа MLS и блокировка прошли |
| Два процесса CLI | Запуск с майнингом 1%, второй оператор без майнинга, сохранение точек входа и Peer ID при перезапуске. Проверено также на скачанном бинарном файле Linux из сборки 3 |
| Миграция каталога | Оба исполняемых файла текущей ветки последовательно открыли один каталог. Сохранены ключ и Peer ID, права ключа 0600. Повреждённый кэш пропущен. Повреждённый ручной список и повреждённый ключ вызвали отказ без замены файлов |

Команды из корня репозитория под Bash

```sh
for crate in p2p-core ledger-core crypto-core crypto-core-ffi; do
  cargo test --locked --release --manifest-path "packages/$crate/Cargo.toml" || exit 1
done
cargo build --release --locked --manifest-path packages/relay-node/Cargo.toml --bins
out="${CARGO_TARGET_DIR:-packages/relay-node/target}/release"
python3 packages/relay-node/tests/operator_smoke.py "$out/spirit-node"
python3 tests/node/migration.py "$out"  # Linux
cd apps/mobile/ios
node scripts/check-android.mjs
node scripts/chat-receive.test.mjs
node scripts/contact-link.test.mjs
node_modules/.bin/tsc --noEmit
node_modules/.bin/expo export --platform ios --output-dir /tmp/spirit-ios-export
node_modules/.bin/expo export --platform android --output-dir /tmp/spirit-android-export
```

Для проверки Kotlin на Linux нужны JDK, Kotlin, JNA, kotlinx-coroutines-core-jvm и org.json. Назначьте переменной `TEST_CP` classpath этих библиотек. Генерируйте привязки из той же собранной библиотеки. Смешивание версий вызывает ошибку UniFFI API checksum mismatch. Из корня репозитория выполните

```sh
cargo build --manifest-path packages/crypto-core-ffi/Cargo.toml --release --locked --lib --bin uniffi-bindgen
out="${CARGO_TARGET_DIR:-packages/crypto-core-ffi/target}/release"
tmp=$(mktemp -d)
"$out/uniffi-bindgen" generate --library "$out/libspiritchat_crypto_core_ffi.so" --language kotlin --out-dir "$tmp" --no-format
m=apps/mobile/ios
a=$m/modules/spiritchat-crypto-core/android/src/main/java/expo/modules/spiritchatcryptocore
kotlinc -cp "$TEST_CP" "$tmp"/uniffi/spiritchat_crypto_core_ffi/*.kt \
  "$a"/{ChatEngine,Groups,PeerEvents,MediaTransfer}.kt \
  "$m"/scripts/{AndroidNodeTest,AndroidChatTest}.kt -include-runtime -d "$tmp/mobile.jar"
for test in AndroidNodeTestKt expo.modules.spiritchatcryptocore.AndroidChatTestKt; do
  java -Djna.library.path="$out" -cp "$TEST_CP:$tmp/mobile.jar" "$test" || exit 1
done
```

## Какие отказы проверены

В `independent_network.rs` и `public_relay_discovery.rs` используются настоящие локальные сокеты libp2p с отключённым mDNS. Для этих сценариев не нужен интернет. После основного прогона шесть тестов повторены ещё три раза, все 18 запусков прошли.

- Участник получает адрес альтернативного узла через Kademlia. После выключения исходного узла клиент перезапускается с пустым списком начальных адресов и находит альтернативу через сохранённый кэш. Четвёртый участник подключается через оставшийся узел и отправляет пакет игрового сервиса. Отдельно проверены отказ незарегистрированного сервиса и превышение размера пакета.
- Один процесс выключается. В это время второй создаёт блок. После запуска первого с прежним ключом и портом соединение восстанавливается и цепочка догоняет пропущенную высоту без ручной команды синхронизации. Сценарии разных веток с общим предком и с расхождением от генезиса проверяет `ledger_sync.rs`.
- Сосед с обычным протоколом Kademlia устанавливает транспортное соединение, но не активирует публикацию в независимой DHT и не попадает в постоянный кэш. Проверены ограничения по подсети, приоритет вручную добавленных узлов и целостность списка при неверном вводе.
- Обнаружение ретранслятора через отдельный DHT-узел, резервирование и отправка в Mailbox. Дополнительно проверены хранение между перезапусками, удаление доставленного конверта, вытеснение, получение через DHT, через микс-сеть и через несколько хопов. Шесть сценариев первого контакта покрывают поиск по имени, QR, устаревший QR, соединение по ключу, шифрование и ответ.

## Что выявила автоматизация

[Первая сборка](https://github.com/B760m670/gamee/actions/runs/52029891775) обнаружила периодический сбой резервирования. Когда ретранслятор подключался к телефону первым, подходящего исходящего адреса не было. Отдельный тест `relay_dialing_the_phone_first_still_provides_a_circuit` воспроизвёл тайм-аут на прежней реализации. Исправление использует адрес на IP уже аутентифицированного входящего соединения. Объявленный адрес не становится проверенным элементом кэша.

Во [второй сборке](https://github.com/B760m670/gamee/actions/runs/52062443635) прошли сетевые тесты, Linux, Windows, macOS и проверка iOS. APK собрался, но эмулятор не нашёл начальную кнопку. До запуска службы тест не дошёл. Причину по старому логу установить нельзя. Добавлены диагностика активного приложения, повторный запуск при потере фокуса главного экрана и обработка зависшего Quickstep на одноразовом эмуляторе.

## Сборка 3 и файлы оператора

Все шесть заданий завершены успешно. На Linux прошли тесты сетевого ядра и реестра. Для iOS выполнены `cargo check --target aarch64-apple-ios` для библиотеки UniFFI и `swiftc -frontend -parse` для нативного модуля.

После обработки зависшего системного лаунчера на эмуляторе Android 15 тест увидел кнопку запуска, запустил узел, дождался статуса «Узел работает», свернул приложение и подтвердил через `dumpsys` работу службы в foreground. Затем открыл интерфейс, нажал «Остановить узел» и проверил отсутствие активной службы. Проверены ZIP из GitHub Actions, контрольные суммы по метаданным Actions, обе ABI в APK и подпись APK v2. У всех трёх настольных сборок прошёл тест запуска двух процессов и повторного подключения после перезапуска.

- [Android 8+, ARM64 и x86-64](https://github.com/B760m670/gamee/actions/runs/52063139047/artifacts/17957646493)
- [macOS Apple Silicon](https://github.com/B760m670/gamee/actions/runs/52063139047/artifacts/17957273495)
- [Linux x86-64](https://github.com/B760m670/gamee/actions/runs/52063139047/artifacts/17956739265)
- [Windows x86-64](https://github.com/B760m670/gamee/actions/runs/52063139047/artifacts/17956454046)

GitHub может потребовать вход для доступа к временному архиву Actions. Отдельное Android-приложение подписано отладочным ключом. Установка не заменяет SpiritChat. Архивы содержат исполняемые файлы. На Unix после извлечения при необходимости выполните `chmod +x spirit-node`.

SHA-256 архивов настольных приложений и распакованного APK

```text
66aefe17d3fe26b9101ecba302ed988a00633adbd464787b120f0fdeb2983106  SpiritNode-0.1-preview.apk
c215b7e2fb0c7e72fa64731be149ba88c2a37798e0e5fbc8ccf83ac8e75e8090  spirit-node-linux.zip
8ffdc315c15685581b4cd1958c3b99cbe6f93964af29e8c9eb551540d30041ab  spirit-node-macos.zip
ebfa012ef6aa9dd0b73469daaaf784ff6803b4d73bd915cdf772b9f3d681b9bd  spirit-node-windows.zip
```

## Границы проверки

Локальные сети на одной машине не моделируют все виды NAT, операторские фильтры, несколько стран, длительный офлайн и атаки с большим числом независимых адресов. Проверка Kotlin на JVM использует реальное ядро и отдельные каталоги. Она не запускает интерфейс SpiritChat на двух физических устройствах. Проверка iOS охватывает компиляцию Rust для устройства и разбор Swift, без полноценной линковки, подписи и запуска на iPhone. Установка в LiveContainer и обновление Android-клиента не выполнялись. Установка как фоновой задачи при входе в ОС, смена Wi-Fi на LTE, перезагрузка телефона, Doze и длительный расход энергии требуют проверки на устройствах.
