// Centralne typy domenowe aplikacji Vinted Studio.
// Wszystkie obrazy (zdjęcia produktów, modelki, wygenerowane) trzymamy jako
// osobne rekordy Blob w tabeli `images` i odwołujemy się do nich po `id`,
// dzięki czemu obiekty produktów/modelek pozostają lekkie.

export type ID = string

/** Stan przedmiotu w obiegu sprzedażowym. */
export type ProductStatus =
  | 'draft' // szkic / w opracowaniu (starszy — nowe przedmioty startują w magazynie)
  | 'incoming' // zamówione, jeszcze nie dotarło do magazynu
  | 'in_stock' // w magazynie, gotowe
  | 'listed' // wystawione na Vinted
  | 'reserved' // zarezerwowane przez kupującego
  | 'sold' // sprzedane
  | 'archived' // wycofane / niedostępne

/** Stan zgodny ze słownikiem Vinted. */
export type Condition =
  | 'nowy_z_metka'
  | 'nowy_bez_metki'
  | 'bardzo_dobry'
  | 'dobry'
  | 'zadowalajacy'

/** Rodzaj obrazu — używany do filtrowania galerii. */
export type ImageKind = 'product' | 'generated' | 'model' | 'reference'

/**
 * Rozdzielczość wyjściowa generowanego obrazu. Obsługiwana natywnie tylko przez
 * rodzine Gemini 3 image (imageConfig.imageSize); litery "K" muszą być wielkie.
 * 1K ≈ 1024px (~1MP), 2K ≈ 2048px (~4MP), 4K ≈ 4096px (~16MP).
 */
export type ImageResolution = '1K' | '2K' | '4K'

export interface ImageRecord {
  id: ID
  /**
   * Pełny obraz. Opcjonalny: rekord może istnieć lokalnie bez bloba, gdy metadane
   * przyszły z synchronizacji z innego urządzenia — blob doczytujemy leniwie z R2.
   */
  blob?: Blob
  mime: string
  width: number
  height: number
  /** Mała miniatura (data URL) do szybkiego renderu list bez ładowania pełnego bloba. */
  thumb: string
  kind: ImageKind
  /** Powiązanie pomocnicze (opcjonalne) dla porządków/kaskad. */
  productId?: ID
  modelId?: ID
  /** Backref dla porządków/kaskad, gdy obraz należy do modelu (współdzielony). */
  designId?: ID
  /** Metadane generacji (gdy kind === 'generated'). */
  meta?: GeneratedImageMeta
  createdAt: number
  /** Czas ostatniej zmiany (ms) — klucz porównania last-write-wins przy synchronizacji. */
  updatedAt: number
}

export interface GeneratedImageMeta {
  modelId?: ID
  prompt: string
  imageModel: string
  /** id zdjęć wejściowych (produkt + ew. dodatkowe). */
  sourceImageIds: ID[]
  /** id zdjęcia-źródła edycji (gdy ten obraz powstał przez "Edytuj z AI"). */
  editedFromId?: ID
  /** Instrukcja edycji wpisana przez użytkownika (prowenancja/audyt). */
  editInstruction?: string
}

/** Konto sprzedażowe (np. dwie osoby / dwa profile Vinted). */
export interface Account {
  id: ID
  name: string
  vintedUsername?: string
  /** Kolor akcentu w UI (hex). */
  color: string
  /** Domyślna prowizja/opłata płatności kupującego — pomocniczo w kalkulacjach. */
  notes?: string
  /** Kiedy Vinted zablokował konto (ms). Zostaje dla historii sprzedaży, ale nie jest
   *  już proponowane do wystawiania (patrz lib/accounts). */
  bannedAt?: number
  /** Osoba, do której należy konto. Konta z tą samą osobą mają wspólny limit działalności
   *  nierejestrowanej i jedną ewidencję sprzedaży (patrz lib/accounts). Puste = konto samo
   *  dla siebie. */
  owner?: string
  createdAt: number
  updatedAt: number
}

/** Zapisana modelka AI — zestaw zdjęć referencyjnych zapewniających spójność postaci. */
export interface AiModel {
  id: ID
  name: string
  /** Krótki opis wyglądu — wstrzykiwany do promptu dla spójności. */
  appearance?: string
  /** id zdjęć referencyjnych (kind: 'reference' lub 'model'). */
  referenceImageIds: ID[]
  /** id zdjęcia okładkowego (jedno z referencyjnych). */
  coverImageId?: ID
  /** Dodatkowe wskazówki do promptu (poza, oświetlenie, tło). */
  promptNotes?: string
  createdAt: number
  updatedAt: number
}

/** Wygenerowana, jeszcze niezapisana propozycja opisu (jedna na styl). */
export interface DescriptionCandidate {
  styleId: string
  styleLabel: string
  text: string
}

/** Zapisany opis produktu w danym stylu. */
export interface SavedDescription {
  id: ID
  styleId: string
  styleLabel: string
  title?: string
  text: string
  /** Czy to aktualnie wybrany / "produkcyjny" opis dla tego produktu. */
  active: boolean
  createdAt: number
}

/** Kto napisał tekst szkicu: Gemini w aplikacji, Lister (Claude, przez scripts/drafts.mjs) albo właściciel. */
export type DraftSource = 'gemini' | 'lister' | 'manual'

/**
 * Gotowy szkic ogłoszenia dla przedmiotu z magazynu („Do wystawienia”): zdjęcia, tytuł,
 * opis i cena. Wystawia właściciel ręcznie na Vinted — aplikacja nigdy się z Vinted nie łączy.
 * Jeden szkic na model (Design) albo samodzielny produkt; rozmiar dochodzi per sztuka.
 */
export interface ListingDraft {
  /** Tytuł BEZ rozmiaru — rozmiar doklejamy per sztuka (titleForSize). */
  title: string
  description: string
  /** Cena wystawienia (zł). */
  price?: number
  /** Najniższa oferta do przyjęcia (zł). */
  minPrice?: number
  /** Skąd cena: własne sprzedaże tego modelu / cena wpisana w magazynie / cena zakupu × mnożnik / szkic. */
  priceBasis?: 'sold' | 'listing' | 'purchase' | 'manual'
  /** Podpowiedź pól formularza Vinted. */
  category?: string
  color?: string
  material?: string
  /** Zdjęcia do wgrania na Vinted, w kolejności (id z tabeli images). */
  photoIds: ID[]
  /** Uwagi do sprawdzenia przed wystawieniem (np. „brak zdjęcia”, „[sprawdź: …]”). */
  warnings?: string[]
  source: DraftSource
  /** Właściciel zmienił tytuł/opis w aplikacji (miara Listera: ile wystawionych bez zmian). */
  edited?: boolean
  /** Kiedy przygotowano nowy zestaw na kolejne wystawienie (nowe zdjęcia AI ze zdjęć produktu,
   *  w innych sceneriach, + nowy tekst). Zestaw jest świeży, dopóki po tej chwili nic nie wystawiono. */
  relistSetAt?: number
  /** Sceneria okładki tego zestawu (id z SCENE_PRESETS). */
  sceneId?: string
  /** Modelka AI na zdjęciach tego zestawu. */
  modelId?: ID
  createdAt: number
  updatedAt: number
}

/** Wymiary produktu (cm) — kupujący na Vinted często o nie pytają. */
export interface Measurements {
  chest?: number // szerokość w klatce / w pasie (płasko)
  length?: number // długość
  sleeve?: number // długość rękawa
  waist?: number
  hips?: number
  inseam?: number // długość nogawki wewn.
  shoulders?: number
  footLength?: number // długość wkładki (buty)
  custom?: string // dowolny dodatkowy opis
}

export interface Product {
  id: ID
  sku?: string
  name: string
  brand?: string
  category?: string
  sizeLabel?: string
  color?: string
  material?: string
  /** Nieedytowalne (bez pola w formularzu) — czytaj DEFAULT_CONDITION; zostaje dla zgodności synchronizacji. */
  condition: Condition
  measurements?: Measurements
  /** Cena zakupu (koszt) — do liczenia marży. */
  purchasePrice?: number
  /** Cena detaliczna (nowa, sklepowa) — baza kalkulatora wyceny; trwała, by przetrwać
   *  nawigację i zasilić w przyszłości podpowiedzi cenowe / SEO / opisy. */
  retailPrice?: number
  /** Cena wystawienia / oczekiwana. */
  listingPrice?: number
  currency: string
  quantity: number
  status: ProductStatus
  /** Konto, do którego przypisany jest przedmiot (opcjonalne). */
  accountId?: ID
  /** Gdy ustawione: produkt jest rozmiarem należącym do modelu; pola wspólne
   *  (nazwa, marka, zdjęcia, opisy) czyta z Design, a własne są wyczyszczone. */
  designId?: ID
  /** Oryginalne zdjęcia produktu. */
  photoIds: ID[]
  /** Zdjęcia wygenerowane na modelce AI. */
  generatedPhotoIds: ID[]
  descriptions: SavedDescription[]
  /** Niezapisane propozycje opisów (per styl) — trwałe, by nie ginęły przy zmianie
   *  zakładki / nawigacji. Zapisanie przenosi je do `descriptions`. */
  descriptionCandidates?: DescriptionCandidate[]
  tags: string[]
  notes?: string
  /** Zdjęcie-okładka (id z photoIds/generatedPhotoIds). Brak => pierwsze zdjęcie. */
  coverImageId?: ID
  /** Adres URL ogłoszenia na Vinted (po wystawieniu). */
  listingUrl?: string
  createdAt: number
  updatedAt: number
  /** Znacznik wystawienia (ms). Pisany przy przejściu w 'listed'; dla starych
   *  ofert backfillowany z updatedAt (przybliżony). Źródło metryk cyklu życia. */
  listedAt?: number
  /** True gdy listedAt pochodzi z backfillu (przybliżony) — UI to sygnalizuje. */
  listedAtApprox?: boolean
  soldAt?: number
  /** Klucz treści wiersza ze źródłowego importu CSV — do idempotentnego ponownego importu. */
  importKey?: string
  /** Szkic ogłoszenia samodzielnego produktu (produkt modelu czyta szkic z Design). */
  listingDraft?: ListingDraft
  /** Scenerie okładek kolejnych wystawień (od najstarszej) — rotacja. */
  listingSceneIds?: string[]
  /** Modelki AI użyte przy kolejnych wystawieniach (od najstarszej) — rotacja. */
  listingModelIds?: ID[]
}

/** Wspólny fason ("Model" w UI) — współdzielony przez warianty rozmiarowe.
 *  Trzyma to, co identyczne między rozmiarami: tożsamość, zdjęcia, opisy. */
export interface Design {
  id: ID
  name: string
  brand?: string
  color?: string
  material?: string
  category?: string
  tags: string[]
  /** Oryginalne zdjęcia produktu — współdzielone przez wszystkie rozmiary. */
  photoIds: ID[]
  /** Zdjęcia na modelce AI — współdzielone. */
  generatedPhotoIds: ID[]
  /** Zapisane opisy (jeden active) — współdzielone. */
  descriptions: SavedDescription[]
  /** Gdzie sztuki modelu są wystawione: ogłoszenie na koncie dla jednej sztuki
   *  (`productId`), rozmiaru albo całego modelu. Puste/brak = nigdzie. */
  listings?: DesignListing[]
  /** Szkic ogłoszenia wspólny dla sztuk modelu (rozmiar dochodzi per sztuka). */
  listingDraft?: ListingDraft
  /** Scenerie okładek kolejnych wystawień (od najstarszej) — rotacja. */
  listingSceneIds?: string[]
  /** Modelki AI użyte przy kolejnych wystawieniach (od najstarszej) — rotacja. */
  listingModelIds?: ID[]
  createdAt: number
  updatedAt: number
}

/** Sztuka (albo rozmiar / cały model) wystawiona na koncie Vinted od `since` (ms). */
export interface DesignListing {
  accountId: ID
  since: number
  /** Jedna sztuka z tym ogłoszeniem — na Vinted każda sztuka to osobne ogłoszenie. */
  productId?: ID
  /** Bez `productId`: wszystkie sztuki rozmiaru (sizeLabel); bez obu — cały model.
   *  Zapisy sprzed ogłoszeń per sztuka. */
  size?: string
  /** Data przybliżona (odczytana z backfillowanych sztuk) — czas sprzedaży jej nie liczy. */
  approx?: boolean
}

export type SaleStatus = 'completed' | 'pending' | 'cancelled' | 'returned'

/** Wpis w ewidencji sprzedaży. */
export interface Sale {
  id: ID
  /** Powiązanie z produktem (opcjonalne — można ewidencjonować ręcznie). */
  productId?: ID
  productName: string
  brand?: string
  accountId?: ID
  /** Cena sprzedaży (to, co zapłacił kupujący za przedmiot). */
  salePrice: number
  currency: string
  /** Kwota wysyłki pobrana od kupującego (zwykle 0 — płaci kupujący bezpośrednio). */
  shippingCharged?: number
  /** Koszt wysyłki poniesiony przez sprzedawcę (jeśli dopłaca). */
  shippingCost?: number
  /** Prowizja płatności / inne opłaty po stronie sprzedawcy. */
  platformFee?: number
  /** Inne koszty (opakowanie, paliwo itp.). */
  otherCosts?: number
  /** Koszt zakupu towaru (przeniesiony z produktu lub wpisany ręcznie). */
  purchaseCost?: number
  quantity: number
  buyer?: string
  paymentMethod?: string
  status: SaleStatus
  notes?: string
  soldAt: number
  createdAt: number
  updatedAt: number
  /** Klucz treści wiersza ze źródłowego importu CSV — do idempotentnego ponownego importu. */
  importKey?: string
}

export type ExpenseKind = 'boost' | 'exposure' | 'other' // podbicie / ekspozycja / inne

/** Skąd pochodzi wpis kosztu: ręczny / import arkusza / odczyt ze zrzutu ekranu. */
export type ExpenseSource = 'manual' | 'import' | 'screenshot'

/** Koszt promocji (podbicie/ekspozycja) lub inny koszt nie-towarowy. */
export interface Expense {
  id: ID
  /** Konto, którego dotyczy koszt (z importu = wybrane konto; ręczny = opcjonalny). */
  accountId?: ID
  kind: ExpenseKind
  /** Oryginalna nazwa z arkusza ("Podbicia", "Ekspozycja", "Podbicia main"). */
  description: string
  /** Kwota kosztu (zł). */
  amount: number
  currency: string
  /** Data poniesienia (ms, lokalne południe — spójnie ze sprzedażą). */
  incurredAt: number
  notes?: string
  createdAt: number
  updatedAt: number
  /** Klucz treści wiersza — do idempotentnego re-importu. */
  importKey?: string
  /** Czas trwania promocji w dniach (Vinted: 3 lub 7). Tylko podbicie/ekspozycja. */
  durationDays?: number
  /** Pochodzenie wpisu — odróżnia odczyt AI od ręcznego (pola opcjonalne, bez migracji). */
  source?: ExpenseSource
  /** ID obrazu (tabela images, kind:'reference') ze zrzutem ekranu — dowód/audyt. */
  screenshotImageId?: ID
  /** Pewność odczytu AI 0–1 (gdy source==='screenshot') — tylko do audytu, nie do logiki. */
  ocrConfidence?: number
}

/** Globalne ustawienia aplikacji (pojedynczy wiersz w tabeli `settings`). */
export interface AppSettings {
  id: 'app'
  geminiApiKey: string
  textModel: string
  imageModel: string
  /** Rozdzielczość generowanych zdjęć (dotyczy modeli Gemini 3 image). */
  imageResolution: ImageResolution
  currency: string
  defaultAccountId?: ID
  /** Domyślna sygnatura/stopka doklejana do opisów (np. info o wysyłce). */
  signature?: string
  /** Czy doklejać stopkę do generowanych opisów. */
  appendSignature: boolean
  /** Licznik wygenerowanych obrazów — do szacowania kosztów (brak darmowego tieru!). */
  imagesGenerated: number
  /** Liczba wariantów generowanych na raz w Studio (1–4). */
  imageVariants: number
  /** Wersja schematu — do migracji. */
  schemaVersion: number
  /** Czas ostatniej zmiany (ms) — klucz porównania last-write-wins przy synchronizacji. */
  updatedAt: number
}

/** Wynik kalkulacji zysku — używany w ewidencji i na dashboardzie. */
export interface ProfitBreakdown {
  revenue: number // salePrice * qty + shippingCharged
  costs: number // purchase + shipping + fee + other (+ magazyn w agregacie)
  profit: number
  margin: number // profit / revenue
  /** Koszt niesprzedanego magazynu zawarty w `costs` (tylko w agregacie). */
  inventoryCost?: number
}
