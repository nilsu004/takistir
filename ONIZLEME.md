# Takıştır yerel ön izleme

Node.js 24+ ile proje ana klasöründe:

```sh
npm ci
npm run dev
```

`http://127.0.0.1:5173` adresini aç. Frontend ve API birlikte çalışmalıdır; yalnız frontend artık bağımsız demo veri kaynağı kullanmaz.

## Müşteri ve yönetici girişi

**My account → Local test accounts** bölümünden müşteri veya Product Manager test hesabını seç. İki rolü aynı anda denemek için normal pencere ile gizli pencereyi veya ayrı tarayıcı profillerini kullan; normal sekmeler oturum çerezini paylaşır.

| Hesap           | E-posta                | Parola          |
| --------------- | ---------------------- | --------------- |
| Customer        | deniz@example.com      | CustomerDemo!24 |
| Product Manager | manager@takistir.local | ManagerDemo!24  |
| Sales Manager   | sales@takistir.local   | SalesDemo!24    |
| Support Agent   | support@takistir.local | SupportDemo!24  |

Yönetici girişinden sonra panel açılır. Panelden **View storefront**, müşteri görünümünden yetkili hesapla **Management panel** bağlantıları kullanılabilir. Katalog, stok, sipariş durumu ve yorum onayları ortak API'den gelir; diğer oturumlar yaklaşık üç saniyede güncellenir. Veriler PostgreSQL'de tutulur ve yeniden başlatmada korunur. `DATABASE_URL` tanımlı değilse API kendi PostgreSQL sunucusunu `backend/data/postgres` içinde başlatır (Docker gerekmez); bu klasör Git'e gönderilmez.

## Demo öncesi temiz kurulum

Örnek siparişlerin tarihi, veritabanının kurulduğu güne göre hesaplanır (1-25 gün önce). `TK-0930` ise bilerek 45 gün öncesidir: 30 günlük iade süresi geçtiği için iade edilemez. Rapor ve iade akışının dolu görünmesi için demodan birkaç gün önce sıfırdan kur: uygulamayı durdur, `backend/data/postgres` klasörünü sil, `npm run dev` ile yeniden başlat. Bu işlem yereldeki tüm verileri siler.

## İncelenebilen akışlar

Müşteri tarafında katalog/arama/sıralama, ürün detayları, sepet/wishlist, giriş/kayıt/profil, mock checkout, sipariş geçmişi, iptal/iade talebi, teslim edilen ürün yorumu ve fatura görünümü bulunur. Product Manager tarafında ürün/kategori/stok yönetimi, sipariş/teslimat ve yorum moderasyonu vardır. Yeni ürünler Sales Manager fiyat atamasını bekler.

Gerçek ödeme alınmaz. Kart bilgisi yalnızca sahte banka kontrolü için API'ye gönderilir; veritabanında sadece kartın son 4 hanesi saklanır. Sales Manager panelinde fiyat/indirim, fatura listesi, gelir/kâr raporları ve mağazaya ulaştığı doğrulanan iadeler için demo refund/stok/bildirim akışı vardır. Gerçek kargo ve gerçek para iadesi kapsam dışıdır. Fatura PDF'i e-posta ile gönderilir; SMTP ayarı yoksa `backend/data/outbox` klasörüne kaydedilir. Fatura ekranından tarayıcının Print / Save PDF akışı kullanılabilir. Live chat mesajları API üzerinden PostgreSQL'e kaydedilir. Demo hesapları production modunda oluşturulmaz; production için `DATABASE_URL` zorunludur.

Figma'nın Home ve Product details ekranlarının tasarım dili korunmuştur. Diğer müşteri ekranları aynı renk/font/bileşen yaklaşımıyla hazırlanmıştır; tüm Figma ekranlarının birebir aktarımı değildir.

Test: `npm run check`. Ayrıntılı senaryo ve sınırlar: `PRODUCT_MANAGER_DEMO.md`, `backend/README.md`.

Sales Manager: `http://127.0.0.1:5173/#/sales-manager`. **My account → Local test accounts → Use Sales Manager demo** ile gir. İndirim bildirimini denemek için ayrı müşteri oturumunda ürünü favorilere ekle, panelden indirim uygula ve müşteride **Notifications** ekranını aç; aynı bilgi müşteriye e-posta ile de gider (SMTP ayarı yoksa `backend/data/outbox/discount-….eml`). İade kartında önce mağazaya dönüşü doğrula, sonra demo iadeyi onayla. Rapor hesapları ve ayrıntılı senaryo: [Sales Manager rehberi](docs/sales-manager.md).
