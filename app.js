// ================= GOOGLE SHEETS CLOUD SYNC CONFIG =================
const GOOGLE_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbx9dbvv0ZmOgaM5T9RL5x2BEog8GC4jl_XVfHCHjNavs7QrDJ8E65-bvNl7GrrmzUeeXw/exec";

// ================= STATE & INITIAL GROCERY DATA =================
        const defaultProducts = [];

        const defaultMembers = [
            { phone: '0812345678', name: 'คุณสมชาย ใจดี', points: 125 },
            { phone: '0898765432', name: 'คุณวิภาดา รักไทย', points: 340 }
        ];

        const defaultStoreSettings = {
            name: 'NineShop ของชำ & ของใช้ในบ้าน',
            address: '88/9 หมู่ 4 ต.ในเมือง อ.เมือง จ.กำแพงเพชร 62000',
            taxId: '0625560008899',
            tel: '089-123-4567'
        };

        // ใช้ key ใหม่สำหรับร้านขายของชำที่มีโครงสร้าง barcode + stock
        let products = JSON.parse(localStorage.getItem('siamgrocery_products_v2')) || defaultProducts;
        let salesHistory = JSON.parse(localStorage.getItem('siamgrocery_history_v2')) || [];
        let holdBills = JSON.parse(localStorage.getItem('siamgrocery_hold_bills')) || [];
        let members = JSON.parse(localStorage.getItem('siamgrocery_members')) || defaultMembers;
        let storeSettings = JSON.parse(localStorage.getItem('siamgrocery_store')) || defaultStoreSettings;
        
        let cart = [];
        let selectedMember = null;
        let currentCategory = 'ทั้งหมด';
        let selectedPaymentMethod = 'cash';
        let currentTotals = { subtotal: 0, discount: 0, vat: 0, total: 0 };
        let lastScannedBarcode = '';
        let html5QrcodeScanner = null;
        let audioCtx = null;

        // ================= GOOGLE SHEETS SYNC FUNCTIONS =================
        async function loadDataFromGoogle() {
            if (!GOOGLE_SCRIPT_URL || !GOOGLE_SCRIPT_URL.startsWith('http')) return;
            try {
                showToast('กำลังซิงค์ข้อมูลจาก Google Sheets...');
                const res = await fetch(GOOGLE_SCRIPT_URL);
                const data = await res.json();

                if (Array.isArray(data.products) && data.products.length > 0) {
                    products = data.products.map(p => ({
                        ...p,
                        barcode: String(p.barcode),
                        cost: Number(p.cost) || 0,
                        price: Number(p.price) || 0,
                        stock: Number(p.stock) || 0
                    }));
                    localStorage.setItem('siamgrocery_products_v2', JSON.stringify(products));
                }
                if (Array.isArray(data.sales) && data.sales.length > 0) {
                    salesHistory = data.sales.map(s => ({
                        ...s,
                        subtotal: Number(s.subtotal) || 0,
                        discount: Number(s.discount) || 0,
                        vat: Number(s.vat) || 0,
                        total: Number(s.total) || 0,
                        received: Number(s.received) || 0,
                        change: Number(s.change) || 0,
                        includeVat: (Number(s.vat) || 0) > 0,
                        items: Array.isArray(s.items) ? s.items : []
                    })).reverse();
                    localStorage.setItem('siamgrocery_history_v2', JSON.stringify(salesHistory));
                }
                if (Array.isArray(data.members) && data.members.length > 0) {
                    members = data.members.map(m => ({
                        ...m,
                        phone: String(m.phone),
                        points: Number(m.points) || 0
                    }));
                    localStorage.setItem('siamgrocery_members', JSON.stringify(members));
                }

                renderProducts();
                updateHistoryBadge();
                showToast('เชื่อมต่อและซิงค์ข้อมูลจาก Google Sheets สำเร็จ!');
            } catch (err) {
                console.error('Load Google Sheets Error:', err);
                showToast('ซิงค์ข้อมูลออนไลน์ไม่สำเร็จ (ใช้งานข้อมูลในเครื่อง)', 'error');
            }
        }

        function syncToGoogle(actionType, saleData = null) {
            if (!GOOGLE_SCRIPT_URL || !GOOGLE_SCRIPT_URL.startsWith('http')) return;
            // กรองรูปภาพ Base64 ที่ยาวเกินลิมิต Google Sheets (50,000 ตัวอักษร/ช่อง) ออกก่อนส่ง
            const safeProducts = products.map(p => ({
                ...p,
                image: (p.image && p.image.length > 45000) ? '' : (p.image || '')
            }));
            const safeSale = saleData ? { ...saleData } : null;

            fetch(GOOGLE_SCRIPT_URL, {
                method: 'POST',
                mode: 'no-cors',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify({
                    action: actionType,
                    products: safeProducts,
                    members: members,
                    sale: safeSale
                })
            }).catch(err => console.error('Sync to Google Error:', err));
        }

        // ================= INITIALIZATION & AUDIO BEEP =================
        window.onload = function() {
            const urlParams = new URLSearchParams(window.location.search);
            const remotePairId = urlParams.get('remote_pair');
            if (remotePairId) {
                initMobileRemoteScanner(remotePairId);
                return;
            }

            updateClock();
            setInterval(updateClock, 1000);
            renderCategories();
            renderProducts();
            updateHistoryBadge();
            updateHoldBadge();
            applyStoreSettingsToUI();
            focusBarcodeInput();
            loadDataFromGoogle();

            // รักษา Focus ที่ช่องสแกนบาร์โค้ดอัตโนมัติเมื่อคลิกพื้นที่ว่าง
            document.addEventListener('click', function(e) {
                const modalIds = ['payment-modal', 'receipt-modal', 'add-product-modal', 'history-modal', 'settings-modal', 'camera-modal', 'quick-item-modal', 'hold-bills-modal', 'member-modal', 'dashboard-modal', 'remote-scanner-modal'];
                const isAnyModalOpen = modalIds.some(id => !document.getElementById(id).classList.contains('hidden'));
                
                const tag = e.target.tagName.toLowerCase();
                if (!isAnyModalOpen && tag !== 'input' && tag !== 'select' && tag !== 'textarea') {
                    focusBarcodeInput();
                }
            });

            // คีย์ลัด F2 สำหรับเปิดหน้าชำระเงิน
            document.addEventListener('keydown', function(e) {
                if (e.key === 'F2') {
                    e.preventDefault();
                    if (cart.length > 0) openPaymentModal();
                }
            });
        };

        function focusBarcodeInput() {
            const input = document.getElementById('barcode-scanner-input');
            if (input) input.focus();
        }

        // สร้างเสียงบี๊บเครื่องสแกนบาร์โค้ดด้วย Web Audio API
        function playBeepSound(type = 'success') {
            try {
                if (!audioCtx) {
                    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
                }
                if (audioCtx.state === 'suspended') {
                    audioCtx.resume();
                }
                const oscillator = audioCtx.createOscillator();
                const gainNode = audioCtx.createGain();
                
                oscillator.connect(gainNode);
                gainNode.connect(audioCtx.destination);

                if (type === 'success') {
                    oscillator.type = 'sine';
                    oscillator.frequency.setValueAtTime(2200, audioCtx.currentTime);
                    gainNode.gain.setValueAtTime(0.15, audioCtx.currentTime);
                    oscillator.start();
                    oscillator.stop(audioCtx.currentTime + 0.09);
                } else {
                    oscillator.type = 'sawtooth';
                    oscillator.frequency.setValueAtTime(320, audioCtx.currentTime);
                    gainNode.gain.setValueAtTime(0.15, audioCtx.currentTime);
                    oscillator.start();
                    oscillator.stop(audioCtx.currentTime + 0.25);
                }
            } catch (e) {
                // ข้ามหากเบราว์เซอร์บล็อกเสียงก่อนมีการโต้ตอบ
            }
        }

        function updateClock() {
            const now = new Date();
            const dateEl = document.getElementById('live-date');
            const timeEl = document.getElementById('live-time');
            if (dateEl) {
                dateEl.textContent = now.toLocaleDateString('th-TH', {
                    weekday: 'short',
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric'
                });
            }
            if (timeEl) {
                timeEl.textContent = now.toLocaleTimeString('th-TH', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit'
                });
            }
        }

        // ================= BARCODE SCANNER LOGIC =================
        function handleBarcodeKeydown(event) {
            if (event.key === 'Enter') {
                event.preventDefault();
                submitManualBarcode();
            }
        }

        function submitManualBarcode() {
            const input = document.getElementById('barcode-scanner-input');
            const code = input.value.trim();
            if (!code) return;
            processBarcodeScan(code);
            input.value = '';
            input.focus();
        }

        function processBarcodeScan(barcode) {
            const cleanCode = barcode.trim();
            if (!cleanCode) return;

            const foundProduct = products.find(p => String(p.barcode) === cleanCode);
            if (foundProduct) {
                dismissUnknownBanner();
                playBeepSound('success');
                addToCart(foundProduct.barcode, true);
                showToast(`สแกน: ${foundProduct.name} (${formatCurrency(foundProduct.price)})`);
            } else {
                playBeepSound('error');
                lastScannedBarcode = cleanCode;
                document.getElementById('unknown-barcode-text').textContent = cleanCode;
                document.getElementById('unknown-barcode-banner').classList.remove('hidden');
                showToast(`ไม่พบรหัสบาร์โค้ด ${cleanCode}`, 'error');
            }
        }

        function dismissUnknownBanner() {
            document.getElementById('unknown-barcode-banner').classList.add('hidden');
            focusBarcodeInput();
        }

        function quickRegisterUnknownBarcode() {
            dismissUnknownBanner();
            openAddProductModal(lastScannedBarcode);
        }

        // Camera Barcode Scanner (Html5-QRCode)
        function openCameraScannerModal() {
            openModal('camera-modal');
            const statusMsg = document.getElementById('camera-status-msg');
            statusMsg.classList.remove('hidden');

            try {
                if (html5QrcodeScanner) {
                    html5QrcodeScanner.clear();
                }
                html5QrcodeScanner = new Html5Qrcode("qr-reader");
                const config = { fps: 10, qrbox: { width: 240, height: 120 } };
                
                html5QrcodeScanner.start(
                    { facingMode: "environment" },
                    config,
                    (decodedText) => {
                        processBarcodeScan(decodedText);
                        closeCameraScannerModal();
                    },
                    (errorMessage) => {
                    }
                ).then(() => {
                    statusMsg.classList.add('hidden');
                }).catch(err => {
                    statusMsg.innerHTML = `
                        <i class="fa-solid fa-video-slash text-2xl mb-2 text-amber-400"></i>
                        <p class="font-semibold text-white">ไม่สามารถเข้าถึงกล้องได้</p>
                        <p class="text-[11px] text-slate-400 mt-1">กรุณาอนุญาตสิทธิ์การใช้กล้อง หรือใช้ปุ่มจำลองด้านล่างเพื่อทดสอบ</p>
                    `;
                });
            } catch (err) {
                statusMsg.innerHTML = `<p class="text-amber-400">เบราว์เซอร์ไม่รองรับการเปิดกล้อง กรุณาใช้ปุ่มจำลองด้านล่าง</p>`;
            }
        }

        function closeCameraScannerModal() {
            if (html5QrcodeScanner) {
                html5QrcodeScanner.stop().then(() => {
                    html5QrcodeScanner.clear();
                }).catch(() => {});
            }
            closeModal('camera-modal');
            focusBarcodeInput();
        }

        function simulateCameraScan(barcode) {
            closeCameraScannerModal();
            processBarcodeScan(barcode);
        }

        // ================= PRODUCT CATALOG LOGIC =================
        function renderCategories() {
            const categories = ['ทั้งหมด', 'อาหารแห้ง', 'เครื่องดื่ม', 'เครื่องปรุง', 'ขนมขบเคี้ยว', 'ของใช้ในบ้าน'];
            const container = document.getElementById('category-tabs');
            container.innerHTML = categories.map(cat => {
                const isActive = cat === currentCategory;
                return `
                    <button onclick="selectCategory('${cat}')" class="px-3 py-1.5 rounded-xl text-xs font-medium whitespace-nowrap transition ${
                        isActive 
                        ? 'bg-emerald-600 text-white shadow-sm shadow-emerald-200' 
                        : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
                    }">
                        ${cat}
                    </button>
                `;
            }).join('');
        }

        function selectCategory(category) {
            currentCategory = category;
            renderCategories();
            renderProducts();
        }

        function filterProducts() {
            renderProducts();
        }

        function renderProducts() {
            const grid = document.getElementById('products-grid');
            if (!grid) return;

            const searchInput = document.getElementById('search-input');
            const query = searchInput ? searchInput.value.toLowerCase().trim() : '';

            const filtered = products.filter(p => {
                const matchCategory = currentCategory === 'ทั้งหมด' || p.category === currentCategory;
                const matchSearch = !query || p.name.toLowerCase().includes(query) || String(p.barcode).includes(query);
                return matchCategory && matchSearch;
            });

            if (filtered.length === 0) {
                grid.innerHTML = `
                    <div class="col-span-full flex flex-col items-center justify-center py-12 text-slate-400">
                        <i class="fa-solid fa-box-open text-3xl mb-2 text-slate-300"></i>
                        <p class="text-sm font-medium">ไม่พบรายการสินค้าที่ค้นหา</p>
                    </div>
                `;
                return;
            }

            grid.innerHTML = filtered.map(p => {
                const stock = p.stock ?? 0;
                const isOut = stock <= 0;
                const isLow = stock > 0 && stock < 10;
                const stockBadge = isOut 
                    ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-100 text-rose-700">หมด</span>`
                    : isLow 
                        ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">เหลือ ${stock}</span>`
                        : `<span class="text-[10px] font-medium px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700">คลัง ${stock}</span>`;

                return `
                <div onclick="handleProductCardClick('${p.barcode}')" class="h-52 bg-white hover:bg-transparent border ${isOut ? 'border-rose-200 opacity-60' : 'border-slate-200/90 hover:border-emerald-400'} rounded-2xl p-2.5 flex flex-col justify-between cursor-pointer transition-all hover:shadow-md active:scale-95 group relative overflow-hidden">
                    <div class="flex justify-between items-start gap-1">
                        ${stockBadge}
                        <button type="button" onclick="event.stopPropagation(); openEditProductModal('${p.barcode}')" class="text-slate-400 hover:text-indigo-600 p-1 rounded-md hover:bg-slate-100 transition" title="แก้ไขสินค้า/สต็อก">
                            <i class="fa-solid fa-pen-to-square text-xs"></i>
                        </button>
                    </div>
                    <div class="my-1 flex flex-1 min-h-0 items-center justify-center text-3xl group-hover:scale-110 transition-transform">
                        ${productVisual(p, 'h-20 w-20 shrink-0 object-contain rounded-lg')}
                    </div>
                    <div>
                        <h3 class="font-semibold text-xs sm:text-sm text-slate-800 line-clamp-1" title="${p.name}">${p.name}</h3>
                        <p class="font-bold text-emerald-600 text-sm sm:text-base mt-0.5">${formatCurrency(p.price)}</p>
                        <div class="mt-1 pt-1 border-t border-slate-100 flex items-center gap-1 text-[10px] font-mono text-slate-400 truncate">
                            <i class="fa-solid fa-barcode text-[9px]"></i>
                            <span>${p.barcode}</span>
                        </div>
                    </div>
                </div>
            `}).join('');
        }

        function handleProductCardClick(barcode) {
            playBeepSound('success');
            addToCart(barcode, true);
        }

        // ================= CART LOGIC =================
        let highlightedBarcode = null;

        function addToCart(barcode, highlight = false) {
            const product = products.find(p => String(p.barcode) === String(barcode));
            if (!product) return;

            const currentStock = product.stock ?? 0;
            const existingItemIndex = cart.findIndex(item => String(item.barcode) === String(barcode));
            const qtyInCart = existingItemIndex > -1 ? cart[existingItemIndex].qty : 0;

            if (currentStock <= qtyInCart) {
                playBeepSound('error');
                showToast(`สินค้า "${product.name}" คงเหลือในคลังไม่พอ (เหลือ ${currentStock} ชิ้น)`, 'error');
                return;
            }

            if (highlight) {
                highlightedBarcode = String(barcode);
            }

            if (existingItemIndex > -1) {
                const item = cart[existingItemIndex];
                item.qty += 1;
                cart.splice(existingItemIndex, 1);
                cart.unshift(item);
            } else {
                cart.unshift({ ...product, cost: product.cost || 0, qty: 1 });
            }
            renderCart();
        }

        function updateItemQty(barcode, delta) {
            const index = cart.findIndex(item => String(item.barcode) === String(barcode));
            if (index === -1) return;

            if (delta > 0 && !cart[index].isQuickItem) {
                const product = products.find(p => String(p.barcode) === String(barcode));
                if (product && (product.stock ?? 0) <= cart[index].qty) {
                    showToast(`สินค้าในคลังมีจำกัด (${product.stock} ชิ้น)`, 'error');
                    return;
                }
            }

            cart[index].qty += delta;
            if (cart[index].qty <= 0) {
                cart.splice(index, 1);
            }
            renderCart();
        }

        function removeFromCart(barcode) {
            cart = cart.filter(item => String(item.barcode) !== String(barcode));
            renderCart();
        }

        function clearCart() {
            if (cart.length === 0 && !selectedMember) return;
            cart = [];
            selectedMember = null;
            updateMemberDisplay();
            document.getElementById('discount-input').value = 0;
            renderCart();
            showToast('ล้างรายการคิดเงินแล้ว');
            focusBarcodeInput();
        }

        // ================= QUICK ITEM (ไม่มีบาร์โค้ด) =================
        function openQuickItemModal() {
            document.getElementById('quick-item-name').value = '';
            document.getElementById('quick-item-price').value = '';
            document.getElementById('quick-item-qty').value = 1;
            openModal('quick-item-modal');
            setTimeout(() => document.getElementById('quick-item-name').focus(), 100);
        }

        function handleAddQuickItem(e) {
            e.preventDefault();
            const name = document.getElementById('quick-item-name').value.trim();
            const price = parseFloat(document.getElementById('quick-item-price').value);
            const qty = parseInt(document.getElementById('quick-item-qty').value) || 1;
            if (!name || isNaN(price)) return;

            const quickBarcode = 'QUICK-' + Date.now();
            highlightedBarcode = quickBarcode;
            cart.unshift({
                barcode: quickBarcode,
                name: name,
                cost: price * 0.7,
                price: price,
                qty: qty,
                emoji: '🏷️',
                isQuickItem: true
            });

            playBeepSound('success');
            closeModal('quick-item-modal');
            renderCart();
            showToast(`เพิ่มรายการด่วน "${name}" แล้ว`);
        }

        // ================= HOLD & RECALL BILLS (พักบิล) =================
        function updateHoldBadge() {
            document.getElementById('hold-badge').textContent = holdBills.length;
        }

        function holdCurrentBill() {
            if (cart.length === 0) {
                showToast('ไม่มีรายการสินค้าในตะกร้าให้พักบิล', 'error');
                return;
            }
            const now = new Date();
            const bill = {
                id: 'HOLD-' + now.getHours().toString().padStart(2, '0') + now.getMinutes().toString().padStart(2, '0') + now.getSeconds().toString().padStart(2, '0'),
                time: now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }),
                cart: JSON.parse(JSON.stringify(cart)),
                member: selectedMember,
                total: currentTotals.total
            };
            holdBills.unshift(bill);
            localStorage.setItem('siamgrocery_hold_bills', JSON.stringify(holdBills));
            updateHoldBadge();

            cart = [];
            selectedMember = null;
            updateMemberDisplay();
            document.getElementById('discount-input').value = 0;
            renderCart();
            showToast(`พักบิล ${bill.id} เรียบร้อยแล้ว`);
        }

        function openHoldBillsModal() {
            const container = document.getElementById('hold-bills-list');
            if (holdBills.length === 0) {
                container.innerHTML = `<div class="text-center py-10 text-slate-400 text-sm">ไม่มีบิลที่พักไว้ในขณะนี้</div>`;
            } else {
                container.innerHTML = holdBills.map((bill, idx) => `
                    <div class="bg-white border border-slate-200 rounded-xl p-3 flex items-center justify-between gap-2 shadow-xs">
                        <div>
                            <p class="font-bold text-sm text-amber-800">${bill.id} <span class="text-xs font-normal text-slate-500">(${bill.time} น.)</span></p>
                            <p class="text-xs text-slate-600">${bill.cart.length} รายการ • ยอดรวม <span class="font-bold text-emerald-600">${formatCurrency(bill.total)}</span></p>
                        </div>
                        <div class="flex gap-1.5">
                            <button onclick="recallHoldBill(${idx})" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg">เรียกคืนบิล</button>
                            <button onclick="deleteHoldBill(${idx})" class="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-600 text-xs rounded-lg"><i class="fa-solid fa-trash"></i></button>
                        </div>
                    </div>
                `).join('');
            }
            openModal('hold-bills-modal');
        }

        function recallHoldBill(index) {
            if (cart.length > 0) {
                showToast('กรุณาคิดเงินหรือพักบิลปัจจุบันก่อนเรียกคืนบิล', 'error');
                return;
            }
            const bill = holdBills[index];
            if (!bill) return;
            cart = bill.cart;
            selectedMember = bill.member || null;
            updateMemberDisplay();
            holdBills.splice(index, 1);
            localStorage.setItem('siamgrocery_hold_bills', JSON.stringify(holdBills));
            updateHoldBadge();
            closeModal('hold-bills-modal');
            renderCart();
            showToast(`เรียกคืนบิล ${bill.id} สำเร็จ`);
        }

        function deleteHoldBill(index) {
            holdBills.splice(index, 1);
            localStorage.setItem('siamgrocery_hold_bills', JSON.stringify(holdBills));
            updateHoldBadge();
            openHoldBillsModal();
        }

        // ================= MEMBER & LOYALTY POINTS =================
        function openMemberModal() {
            document.getElementById('member-search-phone').value = '';
            renderMembersList();
            openModal('member-modal');
        }

        function renderMembersList() {
            const container = document.getElementById('members-list');
            container.innerHTML = members.map((m, idx) => `
                <div onclick="selectMemberByIndex(${idx})" class="flex items-center justify-between p-2.5 bg-slate-50 hover:bg-indigo-50 border border-slate-200 rounded-xl cursor-pointer transition">
                    <div>
                        <p class="text-xs font-bold text-slate-800">${m.name}</p>
                        <p class="text-[11px] text-slate-500">${m.phone}</p>
                    </div>
                    <span class="text-xs font-bold bg-indigo-100 text-indigo-700 px-2.5 py-1 rounded-full">${m.points} แต้ม</span>
                </div>
            `).join('');
        }

        function searchOrSelectMember() {
            const phone = document.getElementById('member-search-phone').value.trim();
            const found = members.find(m => String(m.phone) === phone);
            if (found) {
                selectedMember = found;
                updateMemberDisplay();
                closeModal('member-modal');
                showToast(`เลือกสมาชิก: ${found.name}`);
            } else {
                showToast('ไม่พบเบอร์โทรสมาชิกนี้ สามารถลงทะเบียนใหม่ด้านล่างได้', 'error');
            }
        }

        function selectMemberByIndex(idx) {
            selectedMember = members[idx];
            updateMemberDisplay();
            closeModal('member-modal');
            showToast(`เลือกสมาชิก: ${selectedMember.name}`);
        }

        function registerNewMember(e) {
            e.preventDefault();
            const name = document.getElementById('new-member-name').value.trim();
            const phone = document.getElementById('new-member-phone').value.trim();
            if (!name || !phone) return;
            const newM = { name, phone, points: 0 };
            members.unshift(newM);
            localStorage.setItem('siamgrocery_members', JSON.stringify(members));
            syncToGoogle('syncAll');
            selectedMember = newM;
            updateMemberDisplay();
            closeModal('member-modal');
            showToast(`ลงทะเบียนสมาชิก "${name}" สำเร็จ`);
        }

        function clearSelectedMember() {
            selectedMember = null;
            updateMemberDisplay();
            closeModal('member-modal');
        }

        function updateMemberDisplay() {
            const el = document.getElementById('member-display');
            if (selectedMember) {
                el.innerHTML = `
                    <i class="fa-solid fa-crown text-amber-500"></i>
                    <span class="font-bold">${selectedMember.name}</span>
                    <span class="bg-indigo-600 text-white text-[10px] px-1.5 py-0.5 rounded-full">${selectedMember.points} แต้ม</span>
                `;
            } else {
                el.innerHTML = `
                    <i class="fa-solid fa-user-tag text-indigo-500"></i>
                    <span>ลูกค้าทั่วไป (ไม่สะสมแต้ม)</span>
                `;
            }
        }

        // ================= SALES & PROFIT DASHBOARD =================
        function openDashboardModal() {
            const totalSales = salesHistory.reduce((sum, r) => sum + r.total, 0);
            const totalCost = salesHistory.reduce((sum, r) => {
                const billCost = r.items.reduce((cSum, item) => cSum + ((item.cost || 0) * item.qty), 0);
                return sum + billCost;
            }, 0);
            const totalProfit = Math.max(0, totalSales - totalCost);

            const cashSales = salesHistory.filter(r => r.paymentMethod.includes('เงินสด')).reduce((sum, r) => sum + r.total, 0);
            const qrSales = salesHistory.filter(r => !r.paymentMethod.includes('เงินสด')).reduce((sum, r) => sum + r.total, 0);

            const lowStockItems = products.filter(p => (p.stock ?? 0) < 10);

            document.getElementById('dash-total-sales').textContent = formatCurrency(totalSales);
            document.getElementById('dash-total-profit').textContent = formatCurrency(totalProfit);
            document.getElementById('dash-total-bills').textContent = `${salesHistory.length} บิล`;
            document.getElementById('dash-low-stock-count').textContent = `${lowStockItems.length} รายการ`;
            document.getElementById('dash-cash-sales').textContent = formatCurrency(cashSales);
            document.getElementById('dash-qr-sales').textContent = formatCurrency(qrSales);

            const lowStockContainer = document.getElementById('dash-low-stock-list');
            if (lowStockItems.length === 0) {
                lowStockContainer.innerHTML = `<p class="text-emerald-600 font-medium py-2">สต็อกสินค้าทุกรายการอยู่ในเกณฑ์ปกติ</p>`;
            } else {
                lowStockContainer.innerHTML = lowStockItems.map(p => `
                    <div class="flex items-center justify-between p-2.5 bg-rose-50/70 border border-rose-200 rounded-lg">
                        <span class="font-semibold text-slate-800">${productVisual(p, 'inline-block w-5 h-5 object-cover rounded align-middle')} ${p.name} <span class="font-mono text-[10px] text-slate-500">(${p.barcode})</span></span>
                        <div class="flex items-center gap-2">
                            <span class="font-bold text-rose-600">เหลือ ${p.stock ?? 0} ชิ้น</span>
                            <button onclick="closeModal('dashboard-modal'); openEditProductModal('${p.barcode}')" class="px-2 py-1 bg-white border border-rose-200 text-rose-700 rounded text-[11px] font-semibold hover:bg-rose-100">เติมสต็อก</button>
                        </div>
                    </div>
                `).join('');
            }

            openModal('dashboard-modal');
        }

        function renderCart() {
            const container = document.getElementById('cart-items-container');
            const emptyMsg = document.getElementById('empty-cart-msg');
            const badge = document.getElementById('cart-count-badge');
            const checkoutBtn = document.getElementById('checkout-btn');

            const totalQty = cart.reduce((sum, item) => sum + item.qty, 0);
            badge.textContent = `${totalQty} ชิ้น`;

            if (cart.length === 0) {
                container.innerHTML = '';
                container.appendChild(emptyMsg);
                emptyMsg.classList.remove('hidden');
                checkoutBtn.disabled = true;
                calculateTotals();
                return;
            }

            checkoutBtn.disabled = false;
            container.innerHTML = cart.map(item => {
                const isHighlighted = String(item.barcode) === String(highlightedBarcode);
                return `
                <div class="bg-slate-50 border ${isHighlighted ? 'border-emerald-400 item-highlight' : 'border-slate-200/70'} rounded-xl p-2.5 flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2.5 min-w-0 flex-1">
                        <div class="w-9 h-9 bg-white rounded-lg flex items-center justify-center text-xl shadow-xs shrink-0 overflow-hidden">
                            ${productVisual(item, 'w-9 h-9 object-cover')}
                        </div>
                        <div class="min-w-0 flex-1">
                            <p class="text-xs sm:text-sm font-semibold text-slate-800 truncate">${item.name}</p>
                            <p class="text-[11px] text-slate-500 font-mono">${item.barcode} • ${formatCurrency(item.price)}</p>
                        </div>
                    </div>
                    
                    <div class="flex items-center gap-1.5 shrink-0">
                        <button onclick="updateItemQty('${item.barcode}', -1)" class="w-7 h-7 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 flex items-center justify-center text-slate-600 text-xs transition">
                            <i class="fa-solid fa-minus"></i>
                        </button>
                        <span class="w-6 text-center text-xs font-bold text-slate-800">${item.qty}</span>
                        <button onclick="updateItemQty('${item.barcode}', 1)" class="w-7 h-7 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 flex items-center justify-center text-slate-600 text-xs transition">
                            <i class="fa-solid fa-plus"></i>
                        </button>
                    </div>

                    <div class="text-right min-w-[65px] shrink-0">
                        <p class="text-xs sm:text-sm font-bold text-slate-800">${formatCurrency(item.price * item.qty)}</p>
                        <button onclick="removeFromCart('${item.barcode}')" class="text-[10px] text-rose-500 hover:underline">ลบ</button>
                    </div>
                </div>
            `}).join('');

            highlightedBarcode = null;
            calculateTotals();
        }

        function calculateTotals() {
            const subtotal = cart.reduce((sum, item) => sum + (item.price * item.qty), 0);
            const discountType = document.getElementById('discount-type').value;
            let discountVal = parseFloat(document.getElementById('discount-input').value) || 0;
            if (discountVal < 0) discountVal = 0;

            let discountAmount = 0;
            if (discountType === 'amount') {
                discountAmount = Math.min(discountVal, subtotal);
            } else {
                const pct = Math.min(discountVal, 100);
                discountAmount = subtotal * (pct / 100);
            }

            const afterDiscount = Math.max(0, subtotal - discountAmount);
            const includeVat = document.getElementById('vat-toggle').checked;
            const vatAmount = includeVat ? afterDiscount * 0.07 : 0;
            const grandTotal = afterDiscount + vatAmount;

            currentTotals = {
                subtotal,
                discount: discountAmount,
                vat: vatAmount,
                total: grandTotal,
                includeVat
            };

            document.getElementById('summary-subtotal').textContent = formatCurrency(subtotal);
            document.getElementById('summary-vat').textContent = formatCurrency(vatAmount);
            document.getElementById('summary-total').textContent = formatCurrency(grandTotal);
        }

        // ================= PAYMENT & RECEIPT LOGIC =================
        function openPaymentModal() {
            if (cart.length === 0) return;
            document.getElementById('modal-total-due').textContent = formatCurrency(currentTotals.total);
            document.getElementById('cash-received').value = '';
            document.getElementById('cash-change').textContent = '฿0.00';
            selectPaymentMethod('cash');
            openModal('payment-modal');
            setTimeout(() => document.getElementById('cash-received').focus(), 100);
        }

        function selectPaymentMethod(method) {
            selectedPaymentMethod = method;
            const methods = ['cash', 'promptpay'];
            methods.forEach(m => {
                const btn = document.getElementById(`pm-${m}`);
                if (m === method) {
                    btn.className = 'pm-btn flex flex-col items-center justify-center p-3 rounded-xl border-2 border-emerald-600 bg-emerald-50 text-emerald-700 font-semibold text-xs gap-1.5 transition';
                } else {
                    btn.className = 'pm-btn flex flex-col items-center justify-center p-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-600 font-semibold text-xs gap-1.5 transition';
                }
            });

            document.getElementById('cash-payment-section').classList.toggle('hidden', method !== 'cash');
            document.getElementById('promptpay-payment-section').classList.toggle('hidden', method !== 'promptpay');

            if (method === 'cash') {
                calculateChange();
            } else {
                document.getElementById('confirm-payment-btn').disabled = false;
            }
        }

        function setExactCash() {
            document.getElementById('cash-received').value = currentTotals.total.toFixed(2);
            calculateChange();
        }

        function addCash(amount) {
            const current = parseFloat(document.getElementById('cash-received').value) || 0;
            document.getElementById('cash-received').value = (current + amount).toFixed(2);
            calculateChange();
        }

        function calculateChange() {
            const received = parseFloat(document.getElementById('cash-received').value) || 0;
            const change = received - currentTotals.total;
            const changeEl = document.getElementById('cash-change');
            const confirmBtn = document.getElementById('confirm-payment-btn');

            if (change >= -0.009) {
                changeEl.textContent = formatCurrency(Math.max(0, change));
                changeEl.className = 'text-2xl font-bold text-emerald-600';
                confirmBtn.disabled = false;
            } else {
                changeEl.textContent = 'ยอดเงินไม่พอ';
                changeEl.className = 'text-base font-bold text-rose-500';
                confirmBtn.disabled = true;
            }
        }

        function generateReceiptNumber() {
            const now = new Date();
            const y = now.getFullYear();
            const m = String(now.getMonth() + 1).padStart(2, '0');
            const d = String(now.getDate()).padStart(2, '0');
            const seq = String(salesHistory.length + 1).padStart(3, '0');
            return `INV-${y}${m}${d}-${seq}`;
        }

        function processPayment() {
            let cashReceived = currentTotals.total;
            let changeAmount = 0;

            if (selectedPaymentMethod === 'cash') {
                cashReceived = parseFloat(document.getElementById('cash-received').value) || 0;
                if (cashReceived < currentTotals.total - 0.01) {
                    showToast('กรุณากรอกจำนวนเงินให้ครบถ้วน', 'error');
                    return;
                }
                changeAmount = Math.max(0, cashReceived - currentTotals.total);
            }

            const methodNames = {
                'cash': 'เงินสด (Cash)',
                'promptpay': 'โอนเงิน / PromptPay'
            };

            const now = new Date();
            const earnedPoints = selectedMember ? Math.floor(currentTotals.total / 25) : 0;
            if (selectedMember) {
                selectedMember.points += earnedPoints;
                const mIdx = members.findIndex(m => String(m.phone) === String(selectedMember.phone));
                if (mIdx > -1) members[mIdx].points = selectedMember.points;
                localStorage.setItem('siamgrocery_members', JSON.stringify(members));
            }

            const receiptData = {
                id: generateReceiptNumber(),
                timestamp: now.toLocaleString('th-TH', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }),
                items: JSON.parse(JSON.stringify(cart)),
                subtotal: currentTotals.subtotal,
                discount: currentTotals.discount,
                vat: currentTotals.vat,
                includeVat: currentTotals.includeVat,
                total: currentTotals.total,
                paymentMethod: methodNames[selectedPaymentMethod],
                received: cashReceived,
                change: changeAmount,
                memberInfo: selectedMember ? `${selectedMember.name} (+${earnedPoints} แต้ม | รวม ${selectedMember.points} แต้ม)` : null
            };

            // ตัดสต็อกสินค้าอัตโนมัติ
            cart.forEach(cartItem => {
                if (!cartItem.isQuickItem) {
                    const pIdx = products.findIndex(p => String(p.barcode) === String(cartItem.barcode));
                    if (pIdx > -1) {
                        products[pIdx].stock = Math.max(0, (products[pIdx].stock ?? 0) - cartItem.qty);
                    }
                }
            });
            localStorage.setItem('siamgrocery_products_v2', JSON.stringify(products));
            renderProducts();

            // Save to localStorage history
            salesHistory.unshift(receiptData);
            localStorage.setItem('siamgrocery_history_v2', JSON.stringify(salesHistory));
            updateHistoryBadge();

            // ส่งข้อมูลการขาย + อัปเดตสต็อกขึ้น Google Sheets
            syncToGoogle('addSale', receiptData);

            // Close Payment Modal & Show Receipt
            closeModal('payment-modal');
            populateReceiptModal(receiptData);
            openModal('receipt-modal');

            // Reset Cart & Member
            cart = [];
            selectedMember = null;
            updateMemberDisplay();
            document.getElementById('discount-input').value = 0;
            renderCart();
            showToast('บันทึกการขาย ตัดสต็อก และซิงค์ขึ้น Google Sheets เรียบร้อยแล้ว');
        }

        function populateReceiptModal(data) {
            document.getElementById('rec-store-name').textContent = storeSettings.name;
            document.getElementById('rec-store-address').textContent = storeSettings.address;
            document.getElementById('rec-store-tax').textContent = `เลขประจำตัวผู้เสียภาษี: ${storeSettings.taxId}`;
            document.getElementById('rec-store-tel').textContent = `โทร: ${storeSettings.tel}`;

            document.getElementById('rec-id').textContent = data.id;
            document.getElementById('rec-barcode-text').textContent = data.id.replace(/-/g, '');
            document.getElementById('rec-date').textContent = data.timestamp;

            const memberRow = document.getElementById('rec-member-row');
            if (data.memberInfo) {
                memberRow.classList.remove('hidden');
                document.getElementById('rec-member-info').textContent = data.memberInfo;
            } else {
                memberRow.classList.add('hidden');
            }

            const itemsContainer = document.getElementById('rec-items-list');
            itemsContainer.innerHTML = data.items.map(item => `
                <div class="flex justify-between items-start text-[11px]">
                    <div class="pr-2">
                        <p class="font-medium text-slate-800">${item.name}</p>
                        <p class="text-[10px] text-slate-500">${item.qty} x ${item.price.toFixed(2)}</p>
                    </div>
                    <span class="font-medium shrink-0">${(item.qty * item.price).toFixed(2)}</span>
                </div>
            `).join('');

            document.getElementById('rec-subtotal').textContent = data.subtotal.toFixed(2);
            
            const discountRow = document.getElementById('rec-discount-row');
            if (data.discount > 0) {
                discountRow.classList.remove('hidden');
                document.getElementById('rec-discount').textContent = `-${data.discount.toFixed(2)}`;
            } else {
                discountRow.classList.add('hidden');
            }

            const vatRow = document.getElementById('rec-vat-row');
            if (data.includeVat) {
                vatRow.classList.remove('hidden');
                document.getElementById('rec-vat').textContent = data.vat.toFixed(2);
            } else {
                vatRow.classList.add('hidden');
            }

            document.getElementById('rec-total').textContent = formatCurrency(data.total);
            document.getElementById('rec-method').textContent = data.paymentMethod;
            document.getElementById('rec-received').textContent = data.received.toFixed(2);
            document.getElementById('rec-change').textContent = data.change.toFixed(2);
        }

        function printReceipt() {
            window.print();
        }

        // ================= PRODUCT IMAGE LOGIC =================
        let currentProductImage = '';

        function productVisual(p, imgClass) {
            if (p && p.image) {
                return `<img src="${p.image}" alt="" class="${imgClass}" loading="lazy">`;
            }
            return (p && p.emoji) || '📦';
        }

        function updateImagePreview() {
            const box = document.getElementById('prod-image-preview');
            const removeBtn = document.getElementById('prod-image-remove');
            if (currentProductImage) {
                box.innerHTML = `<img src="${currentProductImage}" alt="" class="w-full h-full object-cover">`;
                removeBtn.classList.remove('hidden');
            } else {
                box.textContent = document.getElementById('new-prod-emoji').value || '📦';
                removeBtn.classList.add('hidden');
            }
        }

        function clearProductImage() {
            currentProductImage = '';
            document.getElementById('prod-image-input').value = '';
            updateImagePreview();
        }

        function removeUniformImageBackground(ctx, width, height) {
            const imageData = ctx.getImageData(0, 0, width, height);
            const pixels = imageData.data;
            const buckets = new Map();
            const addBorderSample = (x, y) => {
                const index = (y * width + x) * 4;
                if (pixels[index + 3] < 200) return;
                const key = ((pixels[index] >> 5) << 6) | ((pixels[index + 1] >> 5) << 3) | (pixels[index + 2] >> 5);
                let bucket = buckets.get(key);
                if (!bucket) {
                    bucket = { count: 0, red: 0, green: 0, blue: 0 };
                    buckets.set(key, bucket);
                }
                bucket.count++;
                bucket.red += pixels[index];
                bucket.green += pixels[index + 1];
                bucket.blue += pixels[index + 2];
            };

            for (let x = 0; x < width; x += 2) {
                addBorderSample(x, 0);
                addBorderSample(x, height - 1);
            }
            for (let y = 0; y < height; y += 2) {
                addBorderSample(0, y);
                addBorderSample(width - 1, y);
            }

            let dominantBucket = null;
            for (const bucket of buckets.values()) {
                if (!dominantBucket || bucket.count > dominantBucket.count) dominantBucket = bucket;
            }
            if (!dominantBucket) return;

            const background = [
                dominantBucket.red / dominantBucket.count,
                dominantBucket.green / dominantBucket.count,
                dominantBucket.blue / dominantBucket.count
            ];
            const visited = new Uint8Array(width * height);
            const queue = new Uint32Array(width * height);
            let queueEnd = 0;
            const thresholdSquared = 65 * 65;
            const matchesBackground = (pixelIndex) => {
                const index = pixelIndex * 4;
                if (pixels[index + 3] < 16) return false;
                const red = pixels[index] - background[0];
                const green = pixels[index + 1] - background[1];
                const blue = pixels[index + 2] - background[2];
                return red * red + green * green + blue * blue <= thresholdSquared;
            };
            const addToQueue = (pixelIndex) => {
                if (!visited[pixelIndex] && matchesBackground(pixelIndex)) {
                    visited[pixelIndex] = 1;
                    queue[queueEnd++] = pixelIndex;
                }
            };

            for (let x = 0; x < width; x++) {
                addToQueue(x);
                addToQueue((height - 1) * width + x);
            }
            for (let y = 0; y < height; y++) {
                addToQueue(y * width);
                addToQueue(y * width + width - 1);
            }

            for (let index = 0; index < queueEnd; index++) {
                const pixelIndex = queue[index];
                const x = pixelIndex % width;
                const y = Math.floor(pixelIndex / width);
                if (x > 0) addToQueue(pixelIndex - 1);
                if (x < width - 1) addToQueue(pixelIndex + 1);
                if (y > 0) addToQueue(pixelIndex - width);
                if (y < height - 1) addToQueue(pixelIndex + width);
            }

            for (let index = 0; index < visited.length; index++) {
                if (visited[index]) pixels[index * 4 + 3] = 0;
            }
            ctx.putImageData(imageData, 0, 0);
        }

        function handleProductImageChange(input) {
            const file = input.files && input.files[0];
            if (!file) return;
            if (!file.type.startsWith('image/')) {
                showToast('กรุณาเลือกไฟล์รูปภาพ', 'error');
                return;
            }
            const reader = new FileReader();
            reader.onload = () => {
                const img = new Image();
                img.onload = () => {
                    try {
                        const maxDimension = 640;
                        const scale = Math.min(1, maxDimension / Math.max(img.width, img.height));
                        const width = Math.max(1, Math.round(img.width * scale));
                        const height = Math.max(1, Math.round(img.height * scale));
                        const sourceCanvas = document.createElement('canvas');
                        sourceCanvas.width = width;
                        sourceCanvas.height = height;
                        const sourceContext = sourceCanvas.getContext('2d');
                        if (!sourceContext) throw new Error('ไม่สามารถประมวลผลรูปภาพได้');
                        sourceContext.drawImage(img, 0, 0, width, height);
                        if (document.getElementById('prod-remove-bg').checked) {
                            removeUniformImageBackground(sourceContext, width, height);
                        }

                        const size = 240;
                        const outputCanvas = document.createElement('canvas');
                        outputCanvas.width = size;
                        outputCanvas.height = size;
                        const outputContext = outputCanvas.getContext('2d');
                        if (!outputContext) throw new Error('ไม่สามารถสร้างรูปตัวอย่างได้');
                        const side = Math.min(width, height);
                        const sx = (width - side) / 2;
                        const sy = (height - side) / 2;
                        outputContext.drawImage(sourceCanvas, sx, sy, side, side, 0, 0, size, size);
                        currentProductImage = outputCanvas.toDataURL('image/png');
                        updateImagePreview();
                    } catch (error) {
                        console.error('ประมวลผลรูปสินค้าไม่สำเร็จ:', error);
                        showToast('ประมวลผลรูปไม่สำเร็จ ลองเลือกรูปอื่น', 'error');
                    }
                };
                img.onerror = () => showToast('เปิดไฟล์รูปนี้ไม่ได้ ลองไฟล์อื่น', 'error');
                img.src = reader.result;
            };
            reader.onerror = () => showToast('อ่านไฟล์รูปไม่สำเร็จ ลองเลือกรูปอื่น', 'error');
            reader.readAsDataURL(file);
        }

        // ================= ADD / EDIT PRODUCT MODAL LOGIC =================
        function openAddProductModal(prefillBarcode = '') {
            document.getElementById('product-modal-title').innerHTML = '<i class="fa-solid fa-barcode text-emerald-600"></i> เพิ่มสินค้าใหม่ / ผูกบาร์โค้ด';
            document.getElementById('edit-prod-original-barcode').value = '';
            document.getElementById('new-prod-barcode').value = prefillBarcode;
            document.getElementById('new-prod-name').value = '';
            document.getElementById('new-prod-cost').value = '';
            document.getElementById('new-prod-price').value = '';
            document.getElementById('new-prod-stock').value = 50;
            document.getElementById('delete-prod-btn').classList.add('hidden');
            currentProductImage = '';
            document.getElementById('prod-image-input').value = '';
            updateImagePreview();
            openModal('add-product-modal');
            setTimeout(() => {
                if (prefillBarcode) {
                    document.getElementById('new-prod-name').focus();
                } else {
                    document.getElementById('new-prod-barcode').focus();
                }
            }, 100);
        }

        function openEditProductModal(barcode) {
            const product = products.find(p => String(p.barcode) === String(barcode));
            if (!product) return;

            document.getElementById('product-modal-title').innerHTML = '<i class="fa-solid fa-pen-to-square text-indigo-600"></i> แก้ไขข้อมูลสินค้าและสต็อก';
            document.getElementById('edit-prod-original-barcode').value = product.barcode;
            document.getElementById('new-prod-barcode').value = product.barcode;
            document.getElementById('new-prod-name').value = product.name;
            document.getElementById('new-prod-cost').value = product.cost || 0;
            document.getElementById('new-prod-price').value = product.price;
            document.getElementById('new-prod-stock').value = product.stock ?? 0;
            document.getElementById('new-prod-category').value = product.category;
            document.getElementById('new-prod-emoji').value = product.emoji;
            document.getElementById('delete-prod-btn').classList.remove('hidden');
            currentProductImage = product.image || '';
            document.getElementById('prod-image-input').value = '';
            updateImagePreview();

            document.querySelectorAll('.emoji-btn').forEach(btn => {
                if (btn.textContent.trim() === product.emoji) {
                    btn.className = 'emoji-btn p-2 text-xl bg-emerald-50 border-2 border-emerald-500 rounded-xl';
                } else {
                    btn.className = 'emoji-btn p-2 text-xl bg-slate-50 border border-slate-200 rounded-xl';
                }
            });

            openModal('add-product-modal');
        }

        function generateRandomBarcode() {
            const randomDigits = '885' + Math.floor(1000000000 + Math.random() * 9000000000);
            document.getElementById('new-prod-barcode').value = randomDigits;
        }

        function selectEmoji(btn, emoji) {
            document.getElementById('new-prod-emoji').value = emoji;
            document.querySelectorAll('.emoji-btn').forEach(b => {
                b.className = 'emoji-btn p-2 text-xl bg-slate-50 border border-slate-200 rounded-xl';
            });
            btn.className = 'emoji-btn p-2 text-xl bg-emerald-50 border-2 border-emerald-500 rounded-xl';
            updateImagePreview();
        }

        function handleSaveProduct(e) {
            e.preventDefault();
            const originalBarcode = document.getElementById('edit-prod-original-barcode').value;
            const barcode = document.getElementById('new-prod-barcode').value.trim();
            const name = document.getElementById('new-prod-name').value.trim();
            const cost = parseFloat(document.getElementById('new-prod-cost').value) || 0;
            const price = parseFloat(document.getElementById('new-prod-price').value);
            const stock = parseInt(document.getElementById('new-prod-stock').value) || 0;
            const category = document.getElementById('new-prod-category').value;
            const emoji = document.getElementById('new-prod-emoji').value;

            if (!barcode || !name || isNaN(price)) return;

            if (originalBarcode) {
                const idx = products.findIndex(p => String(p.barcode) === String(originalBarcode));
                if (idx > -1) {
                    products[idx] = { barcode, name, cost, price, stock, category, emoji, image: currentProductImage };
                    showToast(`อัปเดตสินค้า "${name}" และซิงค์ข้อมูลแล้ว`);
                }
            } else {
                const duplicate = products.find(p => String(p.barcode) === String(barcode));
                if (duplicate) {
                    showToast(`รหัสบาร์โค้ด ${barcode} ซ้ำกับสินค้า "${duplicate.name}"`, 'error');
                    return;
                }
                const newProduct = { barcode, name, cost, price, stock, category, emoji, image: currentProductImage };
                products.unshift(newProduct);
                showToast(`เพิ่มสินค้า "${name}" และซิงค์ข้อมูลแล้ว`);
            }

            try {
                localStorage.setItem('siamgrocery_products_v2', JSON.stringify(products));
            } catch (err) {
                showToast('พื้นที่จัดเก็บเต็ม บันทึกรูปไม่ได้ ลองลบรูปสินค้าอื่นที่ไม่ใช้', 'error');
            }
            syncToGoogle('syncAll');
            closeModal('add-product-modal');
            renderProducts();
            focusBarcodeInput();
        }

        function deleteCurrentEditingProduct() {
            const originalBarcode = document.getElementById('edit-prod-original-barcode').value;
            if (!originalBarcode) return;
            products = products.filter(p => String(p.barcode) !== String(originalBarcode));
            localStorage.setItem('siamgrocery_products_v2', JSON.stringify(products));
            syncToGoogle('syncAll');
            closeModal('add-product-modal');
            renderProducts();
            showToast('ลบสินค้าออกจากระบบและ Google Sheets แล้ว');
            focusBarcodeInput();
        }

        // ================= SALES HISTORY LOGIC =================
        function updateHistoryBadge() {
            document.getElementById('history-badge').textContent = salesHistory.length;
        }

        function openHistoryModal() {
            const container = document.getElementById('history-list-container');
            const summaryText = document.getElementById('history-summary-text');

            const totalRevenue = salesHistory.reduce((sum, r) => sum + r.total, 0);
            summaryText.textContent = `จำนวนบิลทั้งหมด ${salesHistory.length} รายการ | ยอดขายรวม: ${formatCurrency(totalRevenue)}`;

            if (salesHistory.length === 0) {
                container.innerHTML = `
                    <div class="text-center py-12 text-slate-400">
                        <i class="fa-solid fa-receipt text-4xl mb-2 text-slate-300"></i>
                        <p class="text-sm">ยังไม่มีประวัติการขาย</p>
                    </div>
                `;
            } else {
                container.innerHTML = salesHistory.map((rec, index) => `
                    <div class="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
                        <div>
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-indigo-600">${rec.id}</span>
                                <span class="text-[11px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded-md">${rec.paymentMethod}</span>
                            </div>
                            <p class="text-xs text-slate-500 mt-0.5"><i class="fa-regular fa-clock mr-1"></i>${rec.timestamp} • ${rec.items.length} รายการสินค้า</p>
                        </div>
                        <div class="flex items-center justify-between sm:justify-end gap-3 border-t sm:border-t-0 pt-2 sm:pt-0">
                            <span class="font-bold text-base text-slate-800">${formatCurrency(rec.total)}</span>
                            <button onclick="viewPastReceipt(${index})" class="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg text-xs font-semibold transition flex items-center gap-1.5">
                                <i class="fa-solid fa-print"></i> ดูใบเสร็จ / พิมพ์ซ้ำ
                            </button>
                        </div>
                    </div>
                `).join('');
            }
            openModal('history-modal');
        }

        function viewPastReceipt(index) {
            const rec = salesHistory[index];
            if (!rec) return;
            closeModal('history-modal');
            populateReceiptModal(rec);
            openModal('receipt-modal');
        }

        function clearSalesHistory() {
            if (salesHistory.length === 0) return;
            salesHistory = [];
            localStorage.setItem('siamgrocery_history_v2', JSON.stringify(salesHistory));
            updateHistoryBadge();
            openHistoryModal();
            showToast('ล้างประวัติการขายในเครื่องแล้ว');
        }

        // ================= STORE SETTINGS LOGIC =================
        function openStoreSettingsModal() {
            document.getElementById('set-store-name').value = storeSettings.name;
            document.getElementById('set-store-address').value = storeSettings.address;
            document.getElementById('set-store-tax').value = storeSettings.taxId;
            document.getElementById('set-store-tel').value = storeSettings.tel;
            openModal('settings-modal');
        }

        function saveStoreSettings(e) {
            e.preventDefault();
            storeSettings = {
                name: document.getElementById('set-store-name').value.trim(),
                address: document.getElementById('set-store-address').value.trim(),
                taxId: document.getElementById('set-store-tax').value.trim(),
                tel: document.getElementById('set-store-tel').value.trim()
            };
            localStorage.setItem('siamgrocery_store', JSON.stringify(storeSettings));
            applyStoreSettingsToUI();
            closeModal('settings-modal');
            showToast('บันทึกข้อมูลร้านค้าเรียบร้อยแล้ว');
        }

        function applyStoreSettingsToUI() {
            document.getElementById('store-header-name').textContent = storeSettings.name;
        }

        // ================= MODAL HELPERS =================
        function openModal(id) {
            const el = document.getElementById(id);
            el.classList.remove('hidden');
            el.classList.add('flex');
        }

        function closeModal(id) {
            const el = document.getElementById(id);
            el.classList.add('hidden');
            el.classList.remove('flex');
            focusBarcodeInput();
        }

        // ================= UTILITY HELPERS =================
        function formatCurrency(amount) {
            return '฿' + Number(amount || 0).toLocaleString('th-TH', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
            });
        }

        function showToast(message, type = 'success') {
            const container = document.getElementById('toast-container');
            if (!container) return;

            const toast = document.createElement('div');
            const isError = type === 'error';
            toast.className = `flex items-center gap-2.5 px-4 py-3 rounded-xl shadow-lg text-sm font-medium text-white transition-all duration-300 transform translate-y-2 opacity-0 ${
                isError ? 'bg-rose-600' : 'bg-slate-800'
            }`;
            toast.innerHTML = `
                <i class="fa-solid ${isError ? 'fa-circle-exclamation text-rose-200' : 'fa-circle-check text-emerald-400'}"></i>
                <span>${message}</span>
            `;

            container.appendChild(toast);

            requestAnimationFrame(() => {
                toast.classList.remove('translate-y-2', 'opacity-0');
            });

            setTimeout(() => {
                toast.classList.add('opacity-0', 'translate-y-2');
                setTimeout(() => toast.remove(), 300);
            }, 2800);
        }

        // ================= REMOTE MOBILE BARCODE SCANNER (PeerJS) =================
        let remoteHostPeer = null;
        let remoteHostConn = null;
        let remotePairUrl = '';
        let mobileClientPeer = null;
        let mobileClientConn = null;
        let mobileQrScanner = null;
        let mobileCameraPaused = false;
        let lastRemoteScanCode = '';
        let lastRemoteScanTime = 0;

        function setRemoteStatusUI(status, text) {
            const badge = document.getElementById('remote-status-badge');
            const btn = document.getElementById('remote-scanner-btn');
            const btnText = document.getElementById('remote-scanner-btn-text');

            if (status === 'connected') {
                if (badge) {
                    badge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800';
                    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span>${text}`;
                }
                if (btn) {
                    btn.className = 'flex-1 sm:flex-initial flex items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold px-3.5 py-2.5 rounded-xl text-xs sm:text-sm shadow-sm transition active:scale-95';
                }
                if (btnText) btnText.textContent = 'มือถือเชื่อมต่อแล้ว';
            } else if (status === 'waiting') {
                if (badge) {
                    badge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800';
                    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-500 animate-pulse"></span>${text}`;
                }
                if (btn) {
                    btn.className = 'flex-1 sm:flex-initial flex items-center justify-center gap-1.5 bg-sky-600 hover:bg-sky-500 text-white font-semibold px-3.5 py-2.5 rounded-xl text-xs sm:text-sm shadow-sm transition active:scale-95';
                }
                if (btnText) btnText.textContent = 'มือถือสแกน';
            } else {
                if (badge) {
                    badge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-rose-100 text-rose-800';
                    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-rose-500"></span>${text}`;
                }
                if (btn) {
                    btn.className = 'flex-1 sm:flex-initial flex items-center justify-center gap-1.5 bg-sky-600 hover:bg-sky-500 text-white font-semibold px-3.5 py-2.5 rounded-xl text-xs sm:text-sm shadow-sm transition active:scale-95';
                }
                if (btnText) btnText.textContent = 'มือถือสแกน';
            }
        }

        function openRemoteScannerModal() {
            openModal('remote-scanner-modal');

            const warningEl = document.getElementById('remote-https-warning');
            if (warningEl) {
                const isSecure = window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
                warningEl.classList.toggle('hidden', isSecure);
            }

            if (typeof Peer === 'undefined') {
                setRemoteStatusUI('error', 'ไม่สามารถโหลด PeerJS ได้');
                return;
            }

            if (remoteHostPeer && !remoteHostPeer.destroyed) {
                if (remoteHostConn && remoteHostConn.open) {
                    setRemoteStatusUI('connected', 'เชื่อมต่อมือถือเรียบร้อยแล้ว');
                } else {
                    setRemoteStatusUI('waiting', 'รอสแกน QR Code จากมือถือ...');
                }
                return;
            }

            setRemoteStatusUI('waiting', 'กำลังสร้างรหัสเชื่อมต่อ...');
            const customId = 'nineshop-' + Math.random().toString(36).substring(2, 8);
            remoteHostPeer = new Peer(customId);

            remoteHostPeer.on('open', (id) => {
                const baseUrl = window.location.href.split('?')[0].split('#')[0];
                remotePairUrl = `${baseUrl}?remote_pair=${encodeURIComponent(id)}`;

                const urlTextEl = document.getElementById('remote-pair-url-text');
                if (urlTextEl) urlTextEl.textContent = remotePairUrl;

                const qrContainer = document.getElementById('remote-qr-code');
                if (qrContainer) {
                    qrContainer.innerHTML = '';
                    if (typeof QRCode !== 'undefined') {
                        new QRCode(qrContainer, {
                            text: remotePairUrl,
                            width: 192,
                            height: 192,
                            colorDark: '#0f172a',
                            colorLight: '#ffffff',
                            correctLevel: QRCode.CorrectLevel.M
                        });
                    } else {
                        qrContainer.textContent = remotePairUrl;
                    }
                }
                setRemoteStatusUI('waiting', 'รอสแกน QR Code จากมือถือ...');
            });

            remoteHostPeer.on('connection', (conn) => {
                if (remoteHostConn && remoteHostConn.open) {
                    remoteHostConn.close();
                }
                remoteHostConn = conn;

                conn.on('open', () => {
                    setRemoteStatusUI('connected', 'เชื่อมต่อมือถือเรียบร้อยแล้ว');
                    showToast('เชื่อมต่อมือถือสำหรับยิงบาร์โค้ดสำเร็จ!');
                    closeModal('remote-scanner-modal');
                });

                conn.on('data', (payload) => {
                    if (payload && payload.type === 'barcode' && payload.code) {
                        const code = String(payload.code).trim();
                        if (!code) return;
                        processBarcodeScan(code);
                        const matched = products.find(p => String(p.barcode) === code);
                        conn.send({
                            type: 'ack',
                            code,
                            found: Boolean(matched),
                            productName: matched ? matched.name : 'ไม่พบสินค้าในคลัง'
                        });
                    }
                });

                conn.on('close', () => {
                    if (remoteHostConn === conn) {
                        remoteHostConn = null;
                        setRemoteStatusUI('waiting', 'มือถือหลุดการเชื่อมต่อ (สแกนใหม่ได้)');
                        showToast('มือถือตัดการเชื่อมต่อแล้ว', 'error');
                    }
                });
            });

            remoteHostPeer.on('error', (err) => {
                console.error('PeerJS Host Error:', err);
                setRemoteStatusUI('error', 'เชื่อมต่อไม่สำเร็จ: ' + (err.type || 'error'));
            });
        }

        function copyRemotePairUrl() {
            if (!remotePairUrl) return;
            navigator.clipboard.writeText(remotePairUrl).then(() => {
                showToast('คัดลอกลิงก์เชื่อมต่อแล้ว');
            }).catch(() => {
                showToast('ไม่สามารถคัดลอกลิงก์ได้', 'error');
            });
        }

        function disconnectRemoteScanner() {
            if (remoteHostConn) {
                remoteHostConn.close();
                remoteHostConn = null;
            }
            if (remoteHostPeer) {
                remoteHostPeer.destroy();
                remoteHostPeer = null;
            }
            remotePairUrl = '';
            const qrContainer = document.getElementById('remote-qr-code');
            if (qrContainer) qrContainer.innerHTML = '<span class="text-xs text-slate-400">ตัดการเชื่อมต่อแล้ว</span>';
            setRemoteStatusUI('waiting', 'ตัดการเชื่อมต่อแล้ว');
            closeModal('remote-scanner-modal');
            showToast('ตัดการเชื่อมต่อมือถือแล้ว');
        }

        // ---------------- Mobile Client Mode ----------------
        function initMobileRemoteScanner(targetPeerId) {
            const view = document.getElementById('mobile-scanner-view');
            if (view) view.classList.remove('hidden');

            const statusEl = document.getElementById('mobile-conn-status');
            const lastTextEl = document.getElementById('mobile-last-scan-text');
            const lastDetailEl = document.getElementById('mobile-last-scan-detail');

            if (typeof Peer === 'undefined') {
                if (statusEl) {
                    statusEl.textContent = 'โหลด PeerJS ไม่สำเร็จ';
                    statusEl.className = 'text-[11px] text-rose-400';
                }
                return;
            }

            mobileClientPeer = new Peer();
            mobileClientPeer.on('open', () => {
                mobileClientConn = mobileClientPeer.connect(targetPeerId, { reliable: true });

                mobileClientConn.on('open', () => {
                    if (statusEl) {
                        statusEl.textContent = 'เชื่อมต่อกับคอมพิวเตอร์แล้ว (พร้อมยิง)';
                        statusEl.className = 'text-[11px] text-emerald-400';
                    }
                    startMobileCameraScanner();
                });

                mobileClientConn.on('data', (msg) => {
                    if (msg && msg.type === 'ack') {
                        if (lastTextEl) lastTextEl.textContent = msg.code;
                        if (lastDetailEl) {
                            lastDetailEl.textContent = msg.found ? `✔ ${msg.productName}` : `✖ ${msg.productName}`;
                            lastDetailEl.className = msg.found ? 'text-xs text-emerald-300 mt-0.5' : 'text-xs text-rose-400 mt-0.5';
                        }
                    }
                });

                mobileClientConn.on('close', () => {
                    if (statusEl) {
                        statusEl.textContent = 'หลุดการเชื่อมต่อจากคอมพิวเตอร์';
                        statusEl.className = 'text-[11px] text-rose-400';
                    }
                });
            });

            mobileClientPeer.on('error', (err) => {
                console.error('PeerJS Client Error:', err);
                if (statusEl) {
                    statusEl.textContent = 'เชื่อมต่อไม่ได้ กรุณาสแกน QR ใหม่';
                    statusEl.className = 'text-[11px] text-rose-400';
                }
            });
        }

        function sendBarcodeToDesktop(code) {
            const cleanCode = String(code || '').trim();
            if (!cleanCode) return;

            const now = Date.now();
            if (cleanCode === lastRemoteScanCode && now - lastRemoteScanTime < 1500) {
                return;
            }
            lastRemoteScanCode = cleanCode;
            lastRemoteScanTime = now;

            if (navigator.vibrate) navigator.vibrate(80);
            if (typeof playBeepSound === 'function') playBeepSound('success');

            const lastTextEl = document.getElementById('mobile-last-scan-text');
            const lastDetailEl = document.getElementById('mobile-last-scan-detail');
            if (lastTextEl) lastTextEl.textContent = cleanCode;
            if (lastDetailEl) {
                lastDetailEl.textContent = 'กำลังส่งไปที่คอมพิวเตอร์...';
                lastDetailEl.className = 'text-xs text-slate-300 mt-0.5';
            }

            if (mobileClientConn && mobileClientConn.open) {
                mobileClientConn.send({ type: 'barcode', code: cleanCode });
            } else {
                if (lastDetailEl) {
                    lastDetailEl.textContent = 'ยังไม่ได้เชื่อมต่อคอมพิวเตอร์';
                    lastDetailEl.className = 'text-xs text-rose-400 mt-0.5';
                }
            }
        }

        function startMobileCameraScanner() {
            if (typeof Html5Qrcode === 'undefined') return;
            mobileQrScanner = new Html5Qrcode('mobile-qr-reader');
            const config = { fps: 12, qrbox: { width: 250, height: 130 } };

            mobileQrScanner.start(
                { facingMode: 'environment' },
                config,
                (decodedText) => {
                    if (!mobileCameraPaused) {
                        sendBarcodeToDesktop(decodedText);
                    }
                },
                () => {}
            ).catch((err) => {
                console.error('Mobile camera start error:', err);
                const lastDetailEl = document.getElementById('mobile-last-scan-detail');
                if (lastDetailEl) {
                    lastDetailEl.textContent = 'ไม่สามารถเปิดกล้องได้ (ต้องเปิดผ่าน HTTPS และอนุญาตสิทธิ์กล้อง)';
                    lastDetailEl.className = 'text-xs text-amber-400 mt-0.5';
                }
            });
        }

        function toggleMobileCameraPause() {
            mobileCameraPaused = !mobileCameraPaused;
            const btn = document.getElementById('mobile-pause-btn');
            if (btn) {
                btn.innerHTML = mobileCameraPaused
                    ? '<i class="fa-solid fa-play mr-1"></i>สแกนต่อ'
                    : '<i class="fa-solid fa-pause mr-1"></i>พักกล้อง';
            }
        }

        function submitMobileManualBarcode(event) {
            event.preventDefault();
            const input = document.getElementById('mobile-manual-barcode');
            if (!input) return;
            const code = input.value.trim();
            if (!code) return;
            sendBarcodeToDesktop(code);
            input.value = '';
        }
