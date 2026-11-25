# Tomo

Trợ lý đọc tin nhắn công việc. Dán tin vào Tomo để nhận tóm tắt và việc cần làm bằng tiếng Việt, cùng một nháp trả lời theo ngôn ngữ của tin nhận. Khi bạn bấm **Phân tích**, các tin được chọn trong cuộc trao đổi sẽ được gửi đến OpenAI bằng tài khoản của bạn. Bạn tự quyết định nội dung gửi qua Chatwork.

## Khởi động và đăng nhập

Tại Terminal trên máy Mac, mở thư mục dự án và chạy một container.

```sh
cd /Users/hung/tools/tomo-agent
docker compose up -d --build --remove-orphans
```

Chọn **một** cách đăng nhập.

| Cách dùng | Lệnh trong thư mục dự án |
|---|---|
| Tài khoản ChatGPT có quyền dùng Codex | `docker compose exec app codex login --device-auth`. Mở liên kết được in ở Terminal, đăng nhập đúng tài khoản và nhập mã. Nếu workspace yêu cầu, bật quyền đăng nhập bằng mã thiết bị trong cài đặt tài khoản hoặc liên hệ quản trị viên workspace. |
| OpenAI API key có quyền dùng model | `docker compose exec app tomo-login-key`. Dán key ở lời nhắc ẩn rồi nhấn Enter. Để cấp key từ một biến đã có trong shell, dùng `printenv OPENAI_API_KEY | docker compose exec -T app codex login --with-api-key`. |

Mở [Tomo trên máy này](http://127.0.0.1:8765/). Nút trên góc phải cho biết CLI đã nhận cấu hình đăng nhập. Lần phân tích đầu tiên xác nhận OpenAI chấp nhận tài khoản và model. Khi đăng nhập thiếu hoặc bị từ chối, Tomo chặn phân tích và cho phép đọc lịch sử. Nếu lỗi phát sinh sau khi đã lưu tin, bạn có thể chọn lại tin trong lịch sử và bấm **Phân tích** sau khi xử lý lỗi. [Đăng nhập Codex](https://developers.openai.com/codex/auth/)

Kiểm tra đăng nhập bằng `docker compose exec app codex login status`. Để đổi tài khoản, chạy `docker compose exec app codex logout` rồi đăng nhập lại. Dừng bằng `docker compose stop`, bật lại bằng `docker compose up -d`.

## Cấu trúc mã và trách nhiệm

| Tệp | Chạy ở đâu | Công việc |
|---|---|---|
| `public/index.html`, `public/app.js`, `public/style.css` | Trình duyệt | Nhập tin, tìm trao đổi, chọn tin cần trả lời, thêm câu thực tế đã gửi, xem và sao chép nháp. |
| `server.mjs` | Node.js trong container | Nhận HTTP, kiểm tra yêu cầu và đăng nhập, điều phối phân tích, gộp các yêu cầu trùng đang chạy. |
| `store.mjs` | Node.js và SQLite | Lưu hội thoại, quan hệ tin cha–con, các lần phân tích và trích dẫn. Sau khi phân tích thành công, tiêu đề ngắn do AI tạo thay cho tên tạm lấy từ đầu tin. |
| [skill/analyze-chatwork-message/SKILL.md](skill/analyze-chatwork-message/SKILL.md) | Codex | Hướng dẫn cách đọc trao đổi, tóm tắt bằng tiếng Việt, soạn nháp và trích dẫn nguồn. |
| `agent.mjs` | Node.js | Nạp skill, gửi nguyên văn các tin được chọn và JSON schema cho AI, kiểm tra cấu trúc, ngôn ngữ và trích dẫn trong kết quả. |
| `research.mjs` | Node.js và Codex | Tra cứu một chủ đề công khai bằng web, đối chiếu URL trả về với sự kiện tìm kiếm của phiên đó. |
| `codex.mjs` | Node.js gọi Codex CLI qua stdin/stdout | Kiểm tra cấu hình đăng nhập, mở phiên tạm cho một lần suy luận, chuyển lỗi xác thực và hạn mức thành thông báo tiếng Việt. |
| Model mà tài khoản Codex được phép dùng | OpenAI | Đọc tin đích và các tin liên quan, tóm tắt, viết nháp, đề xuất bước còn lại và trích nguyên văn căn cứ. |
| `compose.yaml`, `Dockerfile`, `bin/tomo-login-key` | Docker | Chạy dịch vụ, gắn volume dữ liệu và đăng nhập, nhận key trực tiếp ở Terminal. |

Để đổi cách Agent phân tích hoặc giọng bản nháp, sửa hướng dẫn trong `skill/analyze-chatwork-message/SKILL.md` rồi chạy `docker compose up -d --build app`. Tomo đọc hướng dẫn khi khởi động. Khi bạn bấm **Phân tích**, Tomo sẽ tính lại kết quả nếu nội dung hướng dẫn đã thay đổi.

## Dán tin từ Chatwork

### Nhập tin hôm nay từ Chrome

Đặt tên nhóm được phép nhập trong `.env`, ngăn cách bằng dấu phẩy. Tomo khớp đúng tên hiển thị, phân biệt hoa thường. Danh sách trống sẽ tắt nhập.

```dotenv
CHATWORK_ROOM_WHITELIST=R&D,ビックカメラ案件(社内チャット)
```

Chạy `docker compose up -d --build app` sau khi đổi whitelist. Trên Mac dùng Node.js 22.23 trở lên và Google Chrome. Cài trình đọc một lần bằng `npm ci --prefix importer --ignore-scripts`.

Đăng ký trình đọc chạy trên Mac khi đăng nhập tài khoản người dùng:

```sh
node importer/install.mjs
```

Mặc định `CHATWORK_BROWSER_MODE=existing`. Mở Chatwork trong Chrome đang đăng nhập và bật **Allow remote debugging for this browser instance** trong `chrome://inspect/#remote-debugging`. Lần đầu bật **LIVE**, chọn **Allow / 許可**. Playwright giữ kết nối này qua các lượt quét và các lần tắt/bật LIVE. Khi kết nối Chrome đã mất, Tomo hiện **Kết nối lại** để bạn chủ động cấp quyền cho phiên mới.

**LIVE** đọc danh sách **自分宛て** mỗi 30 giây. **OFF** dừng đọc Chatwork. Trình đọc trên Mac giữ kết nối Chrome ở trạng thái chờ và chỉ kiểm tra công tắc ở localhost. Khi WebUI tạm ngừng, trình đọc cũng ngừng quét. Docker khởi động lại ở trạng thái OFF. Có thể chạy trình đọc ở Terminal bằng `npm --prefix importer run live`. Chế độ tùy chọn `CHATWORK_BROWSER_MODE=profile` dùng hồ sơ Chrome riêng, cần đăng nhập Chatwork trong hồ sơ đó. Chạy lại `node importer/install.mjs` sau khi đổi chế độ.

Tomo kiểm tra ngày Nhật và whitelist rồi đọc văn bản đầy đủ trong thẻ `<pre>` của từng dòng **TO** đến tài khoản `3445020` hoặc **TO ALL**. Hãy để cả hai bộ lọc bật trong **表示設定**. Dòng có **RE** được bỏ qua. Phần tên đứng ngay sau nhãn TO được tách theo cấu trúc HTML, kể cả khi tên có lịch nghỉ mới. Toàn bộ thao tác đọc nằm trong danh sách **自分宛て**. Nếu DOM chỉ chứa bản rút gọn, đó là phần văn bản có thể thu thập.

SQLite lưu người gửi, nhóm, nội dung và các ID thật có trên thẻ. Khi có cả room ID và message ID, WebUI hiển thị **Mở tin gốc trên Chatwork**. Với thẻ thiếu ID, Tomo chống trùng theo nhóm, người gửi, loại TO, phút gửi, nội dung và số thứ tự trong các dòng giống hệt nhau. Nếu chính văn bị sửa và vẫn thiếu message ID, Tomo có thể coi đó là tin khác. Khi đọc lại cùng tin với ID đầy đủ, Tomo thêm link vào hội thoại đang có. Quét và nhập dùng 0 token. Chọn **Phân tích** trên từng hội thoại khi cần.

### Dán thủ công

Dán nguyên văn phần nội dung vào ô **Tin nhắn nhận được** rồi bấm **Phân tích**. Bạn có thể dán các dòng ngắn liên tiếp cùng một lần. Tomo giữ xuống dòng và biểu cảm. AI đọc các dòng trong ngữ cảnh, tóm tắt bằng tiếng Việt và soạn nháp theo ngôn ngữ chính. Với trao đổi nêu một khó khăn cụ thể, phần **Hướng có thể thử** đưa ra vài gợi ý để bạn cân nhắc.

Hội thoại mới và hội thoại từ bản cũ xuất hiện trong mục **Đang mở** ở sidebar. Chọn **Đóng hội thoại** ở cạnh tiêu đề để chuyển vào mục **Đã đóng**. Bấm mục này để xem lịch sử, chọn một hội thoại rồi bấm **Mở lại hội thoại** khi cần xử lý tiếp. Trạng thái được lưu trong SQLite. Đóng hoặc mở lại hội thoại không tốn token.

Với tin chia sẻ (FYI) hoặc thảo luận, **Điểm đáng chú ý** giải thích vấn đề hay quyết định đằng sau lời nhắn. **Hướng có thể thử** đề xuất việc làm cụ thể cùng cách đánh giá kết quả, kể cả khi bạn không cần nhắn lại.

Mở **Tra cứu công cụ hiện tại**, xem hoặc sửa chủ đề công khai rồi bấm **Tra cứu**. Tomo tạo một phiên Codex riêng nhận chủ đề hiển thị và ngày tra cứu. Hãy bỏ tên riêng, tên dự án hoặc chi tiết nội bộ khỏi chủ đề trước khi gửi. Kết quả có cách thử, đánh đổi, liên kết nguồn, thời điểm và số token của lượt tìm web. Tomo lưu kết quả cùng lần phân tích trong SQLite và có thể dùng lại kết quả cùng chủ đề trong 24 giờ. Với hội thoại cũ, bấm **Phân tích** để nhận phần phân tích mới.

## Một lần phân tích diễn ra thế nào?

1. Bạn dán tin và bấm **Phân tích**. Node.js kiểm tra cấu hình đăng nhập và lưu tin gốc vào SQLite. Khi mở trao đổi cũ, bạn có thể chọn **Thêm tin liên quan**, ghi **Tin nhận được** hoặc **Tôi đã trả lời**, rồi phân tích tiếp.
2. Node.js chọn tin đích và các nguồn thuộc cùng cuộc trao đổi. Mặc định chọn các tin nhận được và các câu bạn đã gửi. Nếu trao đổi cũ có ghi chú riêng, bạn có thể chủ động chọn thêm ghi chú đó. Bạn có thể bỏ các tin không liên quan ở **Chọn nguồn**. Node.js gửi nguyên văn mỗi tin đã chọn trong trường `body`, giữ khoảng trắng, xuống dòng và URL. Mỗi yêu cầu HTTP gửi lên Tomo có giới hạn 64.000 byte JSON.
3. Khi cấu hình đăng nhập hiện tại đã thực hiện thành công một lượt gọi kể từ lúc ứng dụng khởi động, Node.js có thể tái sử dụng kết quả cùng đầu vào, model, mức reasoning và phiên bản chỉ dẫn. Một lượt mới mở một phiên Codex tạm và gửi các tin đã chọn.
4. AI trả về JSON chứa tóm tắt, nháp, việc cần làm và trích dẫn kèm ID của tin nguồn. Nháp theo ngôn ngữ của **tin cần trả lời**, kể cả khi câu bạn đã gửi dùng ngôn ngữ khác. Một câu trả lời thực tế có thể giúp AI nhận ra việc đã được giải quyết.
5. Node.js đối chiếu từng trích dẫn với nội dung gốc của đúng tin, kể cả mã ticket trong đường dẫn. Nếu đầu ra chưa đạt, Tomo cho AI thử lại tối đa một lần. Lỗi đăng nhập hoặc hạn mức được trả về ngay. Kết quả hợp lệ được lưu để bạn có thể mở từng trích dẫn và kiểm tra cách AI diễn giải.
6. Khi bạn đổi nguồn, giao diện ẩn nháp cũ. Chọn **Phân tích** để cập nhật. Chỉ tin bạn thêm dưới loại **Tôi đã trả lời** mới được dùng như lời bạn thực sự gửi.

## Nơi lưu dữ liệu và cấu hình

| Dữ liệu | Vị trí |
|---|---|
| Tin, quan hệ trả lời, lịch sử phân tích | SQLite ở `/data/tomo.sqlite`, trong Docker volume `tomo-agent_inbox`, dùng tiếp từ bản trước |
| Phiên đăng nhập ChatGPT hoặc API key | Docker volume riêng `tomo-agent_codex-auth` tại `/home/node/.codex`. Codex CLI quản lý thông tin đăng nhập. |
| Tệp tạm của lần phân tích | Thư mục riêng trên `/tmp` trong container, được dọn khi kết thúc |

Cổng web mặc định là `127.0.0.1:8765`. Ứng dụng dành cho một người trên máy này. Nội dung trong SQLite và thông tin đăng nhập trong Docker volume có thể đọc được bởi người có quyền truy cập Docker. Giao diện không nhận API key. Phiên phân tích được cấu hình với danh sách môi trường và công cụ mở rộng rỗng, tắt shell và tìm kiếm web. Tomo không gắn thư mục Codex của máy Mac và không tự gửi trả lời sang Chatwork. [Giao thức Codex App Server](https://developers.openai.com/codex/app-server/)

Lệnh `docker compose down -v` sẽ xóa **cả lịch sử lẫn phiên đăng nhập**. Docker Desktop hiển thị hai volume ở mục **Volumes**.

### Cấu hình model và reasoning

Sửa `.env` trong thư mục dự án. Khi cài mới, dùng `cp -n .env.example .env` để tạo cấu hình ban đầu.

| Biến | Cách dùng |
|---|---|
| `TOMO_CODEX_MODEL` | Tên model Codex của tài khoản, ví dụ `gpt-6.1-sol`. Để trống để Codex tự chọn. |
| `TOMO_CODEX_REASONING_EFFORT` | Mức suy luận cho từng lượt phân tích. Mặc định là `low`. Có thể chọn `medium`, `high` hoặc mức khác mà model hỗ trợ. |

Sau khi sửa `.env`, chạy `docker compose up -d app` để áp dụng. Xem hai giá trị trong container bằng `docker compose exec app printenv TOMO_CODEX_MODEL TOMO_CODEX_REASONING_EFFORT`. Tên model thực tế của mỗi kết quả nằm ở cuối khung **Phân tích AI**. Bạn cũng có thể đổi cổng web qua `TOMO_PORT`.

## Kiểm thử

Dùng Node.js 22.23 trở lên để chạy `node --test test/*.test.mjs`. Bộ kiểm thử dùng dữ liệu và CLI mô phỏng trong thư mục tạm để kiểm tra luồng dán văn bản nhiều dòng, đăng nhập, trích dẫn, ngôn ngữ bản nháp, tin thực tế đã gửi, cache và lịch sử sau khi khởi động lại.
